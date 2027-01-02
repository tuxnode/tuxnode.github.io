+++
title = "How youki build and run a container (3)"
date = 2026-12-30

[taxonomies]
tags = ["container", "syscall", "oci"]

[extra]
author = "tuxnode"

+++

## TL;DR

前面结合`youki`的代码，补充了`OCI`的一些基础知识

接下来就打算跟随真实的代码分析一个容器是如何被构建，并运行的。

> PS: 这部分的内容代码都集中在[libcontainer crate](https://docs.rs/libcontainer/latest/libcontainer/)

## 抽象设计

从`构建`到`运行`阶段，可以简单理解为一个流水线过程。这个过程有对先后顺序的强制要求，整体大概流程是：

```mermaid
flowchart TD
    A["youki CLI"] --> B{"命令类型"}

    B -->|create / run| C["ContainerBuilder::new()"]
    B -->|exec| C

    C --> D{"选择构建类型"}

    D -->|"as_init()"| E["InitContainerBuilder"]
    D -->|"as_tenant()"| F["TenantContainerBuilder"]

    E --> G["InitContainerBuilder::build()"]
    G --> H["加载 OCI Spec"]
    H --> I["校验 OCI Spec"]
    I --> J["准备容器配置"]

    F --> K["TenantContainerBuilder::build()"]
    K --> L["读取已有容器状态"]
    L --> M["准备新进程配置"]

    J --> N["ContainerBuilderImpl"]
    M --> N

    N --> O["ContainerBuilderImpl::create()"]

    O --> P["Main Process"]
    P --> Q["Intermediate Process"]
    Q --> R["Init Process"]

    R --> S["初始化容器环境"]
    S --> T["等待启动通知"]
    T --> U["Executor"]
    U --> V["执行 Container Workload"]
```

可以观察到，youki 为此设计了三个抽象进行分工解耦：

- `ContainerBuilder` 负责收集公共配置。
- `InitContainerBuilder` 负责描述创建一个新容器需要什么。
- `ContainerBuilderImpl` 负责把这些配置真正转化为运行中的容器进程。

### ContainerBuilder

[Source Code](https://docs.rs/libcontainer/latest/libcontainer/container/builder/struct.ContainerBuilder.html)

youki 使用这个 Builder 为一个公共 Builder。它并不专门用于创建新容器，而是同时支持两种场景：

- `Init Container`：从 OCI Bundle 创建一个新的容器。
- `Tenant Container`：在已有容器中执行额外进程，对应 `youki exec`。

其中存在很多大量重复的公共配置，**Container ID**，**Root Path**等

如果将这些配置分别写进两个 Builder，就会出现大量重复代码。因此出现了这个公共结构体。

同时它也提供了[转换方法](https://docs.rs/libcontainer/latest/libcontainer/container/builder/struct.ContainerBuilder.html#method.as_init) 便于相互转换:

```rust
pub fn as_init<P: Into<PathBuf>>(
    self,
    bundle: P,
) -> InitContainerBuilder

pub fn as_tenant(
    self,
) -> TenantContainerBuilder
```

可以注意到一个细节，是两个转换函数的返回值类型是`self`，意味着完整消费了所有权。

这是因为进入 Init 或 Tenant 阶段后，Builder 的语义已经发生变化，之前的公共 Builder 不能被重复使用。利用 Rust 的声明周期检查器，让错误的构建流程在`编译期`就会报错，是一次很好的应用。

### InitContainerBuilder

[Source Code](https://docs.rs/libcontainer/latest/libcontainer/container/init_builder/struct.InitContainerBuilder.html)

创建新容器和进入已有容器，是两种不同的业务流程，所以这里的语义更加强调了**Init**，也就是**创建新容器**的流程。

两个不同的业务流程，对于其中执行的细节要求都不同。所以这个结构体就是为了专门处理这一个使用的。

另外，`InitContainerBuilder` 不只是配置对象，它还会承担 Init Container 特有的构建准备工作。

### ContainerBuilderImpl

[Source Code](https://github.com/youki-dev/youki/blob/v0.9.0/crates/libcontainer/src/container/builder_impl.rs#L22-L73)

第三层的抽象。前面的两个 Builder 主要解决的是：**用户想要创建什么类型的容器，以及需要提供什么配置。**

但是真正创建容器涉及很多底层操作：

- 创建主进程与中间进程。
- 使用 `clone` 创建子进程。
- 建立进程间通信管道。
- 处理 namespace 切换。
- 同步 UID/GID Mapping。
- 等待 init process 就绪。
- 出错时进行资源清理。

这些事情并不应该由面向用户的 Builder API 直接承担，所以为了隐藏实现细节，这个结构体就承担了这个责任。

没有将 ContainerBuilderImpl 中的底层操作集成到 InitContainerBuilder 也是很优秀的解耦设计。

创建新容器和进入正在执行的容器底层有大量可复用的工作，所以由单独的结构体承担。

这里也体现了一个重要的工程原则：

> **将业务差异留在上层，将可以复用的底层机制集中到内部实现层。**

参考：[DeekWiki](https://deepwiki.com/youki-dev/youki/1.1-architecture)

## Creating

在机器上运行`docker run`时，给用户的感受是 docker 将一个 image 创建成为一个进程。

这一步在 youki 的函数语义中是 `build()`，这个过程创建并初始化一个 Container 所需的运行时环境。它不等于启动容器内的用户程序。

```rust
pub fn create(args: Create, root_path: PathBuf, systemd_cgroup: bool) -> Result<()> {
    ContainerBuilder::new(args.container_id.clone(), SyscallType::default())
        .with_executor(default_executor())
        .with_pid_file(args.pid_file.as_ref())?
        .with_console_socket(args.console_socket.as_ref())
        .with_root_path(root_path)?
        .with_preserved_fds(args.preserve_fds)
        .validate_id()?
        .as_init(&args.bundle)
        .with_systemd(systemd_cgroup)
        .with_detach(true)
        .with_no_pivot(args.no_pivot)
        .build()?;

    Ok(())
}
```

这里就能看出，前面的方法在处理配置，直到后面的 `build()`函数

```rust
pub fn build(self) -> Result<(Container, Option<OwnedFd>), LibcontainerError>;
```

`build()`返回一个 `Contaiuer`，作为构建好的环境，使容器进入**Created**状态。

### build()

[Source Code](https://docs.rs/libcontainer/latest/src/libcontainer/container/init_builder.rs.html#78-146)

整个 Build 的过程可以分为三个部分：

- 加载配置（Runtime Spec, Namespace Config, systemd, Rootfs, Console Socket）
- 初始化容器运行时状态
- 调用`ContainerBuilderImpl::creat()`

那么就要深入实现细节

### creat()

[Source Code](https://github.com/youki-dev/youki/blob/v0.9.0/crates/libcontainer/src/container/builder_impl.rs#L76-L229)

这里核心的启动运行时环境的实现函数是`run_container()`:

```rust
fn run_container(&mut self) -> Result<(Pid, Option<OwnedFd>), LibcontainerError>;
```

这个函数的语义并不是启动容器，而是正式启动了`OCI Runtime 进程`

这里值得注意的是几个设置运行时环境时的细节：

- 防止OOM导致操作系统杀死进程 -> [Reference](https://dev.to/rrampage/surviving-the-linux-oom-killer-2ki9)
- 关闭进程`Core Dump`，减少暴露攻击面，提高隔离性 -> [Reference](https://stackoverflow.com/questions/58704192/how-to-disable-core-file-dumps-in-docker-container)

#### OOM

> // If Out-of-memory score adjustment is set in specification.  set the score
>
> // value for the current process check
>
> // https://dev.to/rrampage/surviving-the-linux-oom-killer-2ki9 for some more
>
> // information.
>
> //
>
> // This has to be done before !dumpable because /proc/self/oom_score_adj
>
> // is not writeable unless you're an privileged user (if !dumpable is
>
> // set). All children inherit their parent's oom_score_adj value on
>
> // fork(2) so this will always be propagated properly.

Linux kernel 通过 OOM Score 来决定在内存负荷高时，要杀死哪个进程

youki 为什么不直接设置最终容器 Init Process 的 OOM Score，而是设置当前进程

因为 Linux 有一个重要的进程继承机制：

**通过** `fork()` **创建的子进程会继承父进程的** `oom_score_adj`**。**

因此，youki 可以在创建容器进程树之前设置一次，让后续创建的子进程继承这个值

#### dumpable

当进程发生某些致命错误时，Linux 会将进程状态存储到 `core`文件中

其中可能包含用户名密码等敏感信息，还包含堆栈状态等运行时信息。

如果其他进程尝试`ptrace`，此时关闭 core dump， 普通情况下就不能通过 `PTRACE_ATTACH` 附加到它

#### Load Linux Configuration

[Intel RDT Reference](https://www.intel.com/content/www/us/en/architecture-and-technology/resource-director-technology.html)

```rust
let mut intel_rdt_dir = None;
let mut intel_rdt_monitoring_dir = None;
   if let Some(linux) = self.spec.linux() {
      if let Some(intel_rdt) = linux.intel_rdt() {
           let container_id = self.container.as_ref().map(|c| c.id());
           let (dir, mon_dir) = setup_intel_rdt(container_id, &init_pid, intel_rdt)?;
           intel_rdt_dir = dir;
           intel_rdt_monitoring_dir = mon_dir;
      }
   }
```

可以观察到接下来就设置了一些参数，其中额外设置了`Intel RDT`。这个接口是 Intel 提供的，可以直接在硬件层面控制缓存（具体说明见上Reference）

### Save

接下来就是加载配置，最终组成一个`Container`对象，并持久化保存到磁盘中。

由于容器运行时不仅要管理进程，还需要为使用者提供额外的容器信息，也就是这里`container.save()`存在的意义

> 将每一个容器的`Meta Data`存储起来

让 **youki 能够在不同命令、不同进程之间持续管理同一个容器**，也可以理解为是 youki 维护的一个容器数据库

## End

到这里，`youki` 的构建阶段基本上就串起来了：最外层的 `ContainerBuilder` 收集公共参数，转换到 `InitContainerBuilder` 之后补齐创建新容器所需的语义，最后交给 `ContainerBuilderImpl` 去做真正脏的活。每一步的所有权转移都对应着一次语义的收窄，`as_init()` 消费掉 `self` 被编译器挡住的那些错误调用，其实就是整个设计里最直观的一处体现。

回过头看，`build()` 做的事情比字面上要克制得多。它只是把运行时环境准备好，把进程停在一个「已创建」的状态上，然后通过 `container.save()` 把元数据落盘。至于容器内真正要跑的用户程序，要等后面的启动阶段再接手。这种把「准备」和「启动」拆开的做法，正好呼应了 OCI 里 `create` 与 `start` 两个独立命令的划分，也让 `youki` 能在不同进程之间靠磁盘上的元数据持续管理同一个容器。

另外几个细节也挺有意思。OOM Score 和 `dumpable` 都是在当前进程上设置的，靠的是 `fork()` 的继承把它传给后续的子进程；`Intel RDT` 那段则说明容器隔离并不只是 namespace 和 cgroup，硬件层面的缓存控制同样可以纳入运行时配置。这些点单看都不复杂，但放在一起就能解释清楚一个容器运行时到底要在哪些层面动手。

