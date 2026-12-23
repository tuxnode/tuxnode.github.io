+++
title = "OpenContainer: OCI 和 进程隔离"
date = 2026-12-23

[taxonomies]
tags = ["Container", "syscall", "kernel"]

[extra]
author = "tuxnode"
+++

## TL;DR

以前看 B 站 UP 主「原子能」讲容器相关的视频时，容器生态其实已经相当成熟。但放到今天——云原生普及、基础服务全面上云，再叠加上我对基础设施的那点执念——容器终于成了我愿意花时间认真啃的一块领域。

聊到虚拟化与隔离，工程界其实走出了两条挺有意思的路线：

- Container：面向应用打包，把运行时和依赖收进同一个交付单元，轻量、易于分发。

- MicroVM：换个思路做虚拟机，精简内核、砍掉 BIOS 和冗余驱动，把启动开销压到极低；[Firecracker](https://github.com/firecracker-microvm/firecracker)就是典型项目，很适合强隔离、短生命周期的工作负载。

但`MicroVM`就是另一个领域了。

后面学习Container的Runtime项目我选择的是[youki](https://github.com/youki-dev/youki)。一方面是我对 Rust 工程范式相对 Golang 来说更熟悉，另一方面则是可以暂时不涉及太多 [runc](https://github.com/opencontainers/runc) 这样成熟项目的工程实践细节。

## OCI

OCI，`Open Container Initiative`。该项目由 Linux 基金会发起，解耦容器的“构建、分发、运行”，避免被单一厂商（如早期 Docker）绑定

> The Open Container Initiative is an open governance structure for the express purpose of creating open industry standards around container formats and runtimes.

目前`OCI`主要制定了三个部分的重要规范

| 规范名称 | 管理范围 | 核心接口 |
| --- | --- | --- |
| Runtime Spec | 容器怎么在宿主机上被创建、启动、暂停、销毁 | config.json + Filesystem Bundle + 生命周期 CLI |
| Image Spec | 镜像在磁盘上长什么样、怎么分层与校验 | Manifest / Index / Config / Layer Tarballs |
| Distribution Spec | 镜像和制品怎么通过 HTTP 在仓库间拉取和推送 | /v2/ RESTful API 协议 |


## Image Spec

Image Spec 解决的是**如何用确定性的字节表示一个跨平台镜像**。

最直觉的方案其实是，如果我把文件系统打包一下就好了，但是它有两个问题：

- 重复下载浪费带宽
- 无法证明本地拿到的字节和远端声称的是同一份

在OCI的设计中，镜像是通过`内容进行寻址的`：不依靠文件名，而是通过其密码学哈希(sha256)进行定位。

为此OCI将一个镜像分为不同的层，而且使用了`Copy on Write`的设计，同时还将不同的层组织为一个有向无环图：

- Layer Blob（某一层的文件系统归档）→ 算哈希得到 digest
- Config JSON（环境变量、入口命令、层列表）→ 算哈希得到 digest
- Manifest（清单，引用 Config 和各层 Layer）→ 算哈希得到 digest
- Index（多架构索引，引用不同平台的 Manifest）→ 算哈希得到 digest

上层引用下层。只要底层某一个 Layer 的字节改了 1 bit，它的 digest 就会变，进而级联改变引用它的 Manifest 的 digest

这样可以同时解决浪费下载带宽和下载校验的问题

当然还额外设定了一些标准：

- **Image Index（多架构索引）**：可选的入口对象，把同一个 tag 映射到不同平台/架构的 Manifest（如 `linux/amd64`、`linux/arm64`）。
- **Image Manifest（镜像清单）**：描述单个目标镜像的组成，指向一个 Config 对象和一组有序的 Layer。
- **Whiteout 删除机制**：层是只读增量叠加的，删除上一层文件通常通过 `.wh.<filename>`（或 `.wh..wh..opq` 不透明目录标记）在合并视图中遮蔽。


## Distribution Spec

Distribution Spec 定义了客户端与 Registry 之间的 HTTP(S) 交互契约。

包含以下：
- **拉取链路**：先取 Manifest（校验引用与媒体类型），再按需拉取 Config 与 Layer Blob。
- **推送链路**：通常先上传 Blob（支持分块上传），最后提交 Manifest，降低出现“悬空引用”的概率。
- **目录与管理**：支持标签列表、按 digest 删除等基础管理语义。

现代镜像仓库不仅存容器镜像，还会存 SBOM、签名、漏洞扫描报告。通过描述符与 Referrers 机制，可以把这些附属制品按 digest 挂在目标镜像上，而无需改写原镜像本身。

## Runtime Spec

Runtime Spec 是最贴近操作系统内核的一层，它规定了底层运行时如何把静态目录变成受控进程。

运行时环境需要一个Filesystem Bundle，一个标准的 Bundle 目录通常包含：

```text
<bundle-dir>/
├── config.json      # 必填：process、root、mounts、linux namespaces/cgroups、hooks 等
└── rootfs/          # 默认根文件系统目录（也可由 config.json 的 root.path 指定）
```

Bundle 属于Container Runtime 内部实现的概念，而不是属于 Docker 这种调度程序。

运行时只需要按照规范读取这些配置，解压rootfs，并管理create -> start -> kill -> delete即可

其中 **`create` 与 `start` 分离** 是工程上最关键的设计：
- `create` 阶段完成配置校验、namespace/cgroup 准备、rootfs 挂载与 init 进程骨架拉起，但**不执行用户主进程**，停在就绪同步点。
- 这为上层编排器留出了注入网络（如 veth/IP）、挂载密钥或执行 `createRuntime` / `createContainer` / `startContainer` / `poststart` / `poststop` Hook的窗口。

以 Rust 运行时 `create` 装配为例，在像 `youki` 这类基于 `libcontainer` 的实现中，`create` 入口本质上是在做 Builder 装配与阶段校验：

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


## 进程隔离

在操作系统里，进程隔离的核心目标很直接：**让多个程序共享同一套物理 CPU、内存、文件系统和网络硬件，却各自觉得自己独占了整台机器**

而这个进程隔离的核心实现就是由`Linux`内核提供的。

操作系统已经通过`虚拟内存`等为进程提供了一个虚拟化，但是这个只解决了进程间不会互相干扰物理内存的问题，在云时代还有下面的问题：

- 同一 UID 的进程能看到彼此的 /proc 信息、甚至互相发信号
- 端口空间、路由表都共享，不同进程想绑定一个端口号时就会发生冲突
- 默认共享同一棵目录树和挂载表，配置、临时文件、敏感路径容易互相踩踏
- UTS、System V / POSIX IPC 等全局对象依然会冲突

> 这时候就通过内核提供的**Namespace**隔离开，防止这些冲突

- 资源无法管控，某个进程无限fork就会拖慢整个机器

> Kernel提供Cgroups，从内核调度器与子系统层面做配额

- 同一台机器上跑两个服务，库版本冲突、环境变量污染

> 使用独立的rootfs，每个进程都有单独的运行时环境

- syscall无法限制，暴露太多攻击面

> 内核通过 **seccomp**为进程设置系统调用规则，运行时可以按 `config.json` 里的配置只放开必要的 syscall；再配合 **Capabilities** 拆分 root 权限，并由 AppArmor / SELinux 这类 LSM 兜底，限制进程能访问的资源。

## 最后

回头看 OCI 的三个规范，它们解决的是同一件事的不同侧面：

- **Image Spec** 让镜像的每一层字节都可以被寻址、校验和复用；
- **Distribution Spec** 让这些字节能在客户端与 Registry 之间稳定地拉取和推送；
- **Runtime Spec** 规定这些字节最终如何被装配成一个受控进程。

这也是容器与虚拟机最根本的区别。虚拟机模拟出一台新机器，容器则直接复用宿主机内核已有的隔离能力，只是给普通进程重新划分了单独的环境。

镜像里没有内核，Runtime 里也没有魔法。
