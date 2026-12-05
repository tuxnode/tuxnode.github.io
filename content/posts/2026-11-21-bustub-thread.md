+++
title = "bustub的多线程共享读锁设计"
date = 2026-11-21

[taxonomies]
tags = ["cpp", "datebase", "async", "design"]

[extra]
author = "tuxnode"
+++

## TL;DR
在做[bustub](https://github.com/cmu-db/bustub) 实验的[Project 1](https://15445.courses.cs.cmu.edu/spring2026/project1/)时，在实现`BufferPoolManager`时，就需要开始接触C++-17的并发编程。

一开始最容易写出来的版本，是给整个`BufferPoolManager`配一把大锁。可以运行，但它把本不相关的操作也串成了一条队列。

所以这套设计的重点并不是“加了几把锁”，而是两个更基本的判断：

- 锁的粒度应该对齐数据的归属。页面数据归`FrameHeader`，全局元数据归`BufferPoolManager`，谁的数据谁来锁，无关的线程自然就不会互相等
- 锁的生命周期应该托管给持有它的对象。`PageGuard`把“加锁、pin、解锁、unpin”收成一次构造和一次析构，顺序不再靠人记

前者决定并行度，后者决定正确性。

## 三层架构

在阅读到[BufferPoolManager](https://github.com/cmu-db/bustub/blob/master/src/include/buffer/buffer_pool_manager.h)的代码时，我们可以发现`BufferPoolManager`只是扮演了一个调度者的角色，负责全局路由与生命周期编排。提供`NewPage()`这样的接口提供给上层调用。

它的核心作用是维护一个固定大小的**缓冲区**，并负责**Disk Page**的换入、换出以及**脏页写回** 。它是内存缓冲区的维护者

既然定位清晰了，那么它要实现的目的也就很清晰:

- 保证容量和ID映射的边界
- 保证脏页写回的持久化语义
- 并发与锁安全，避免发生Race Condation和Dead Lock
- 安全地与磁盘调度进行交互

既然如此，设置足够细致的锁，管理好对象生命周期就很有必要。

目前我们面临着三个抽象: 
[source code](https://github.com/cmu-db/bustub/blob/master/src/include/buffer/buffer_pool_manager.h)

> `FrameHeader`: 持有原子计数和共享互斥锁, 并真正存储数据的结构体
>`ReadPageGuard/WritePageGuard`： 进行了RAII封装的BufferPage读写锁
>`BufferPoolManager`：管理和调度Buffer的中心

### 锁的保护范围和访问语义

要看懂BufferPoolManager中的锁设计，首先要确认其锁的访问边界

bustub中的`bpm_latch_`：保护的是缓冲池全局元数据（page_table_, frames_,ArcReplacer_等）。如果所有页面读/写都用一把 bpm_latch_ ，哪怕线程 A 读 1 号页、线程 B 读 2 号页，也得互相排队。所以在`FrameHeader`中，会有单独的`std::shared_mutex`管理。

### 追踪一个锁的生命周期

在观察架构的时候，会发现`BufferPoolManager`和`PageGuard`的成员变量都不是真正设置一个锁，而是设置一个`shared_ptr`指向一个`std::mutex`（其中FrameHeader是成员变量有一个`std::shared_mutex`，这个是另外一个设计了）,这些指针在构造函数中通过参数传递进来。

那么先看一段代码
```C++
struct UnsafeBPM {
  std::mutex bpm_latch_;
  ~UnsafeBPM() { std::cout << "UnsafeBPM Drop" << std::endl; }
};

struct UnsafeGuard {
  std::mutex &latch_;
  bool active_{true};
  explicit UnsafeGuard(std::mutex &latch) : latch_(latch) {}

  ~UnsafeGuard() {
    if (active_) {
      // 如果 UnsafeBPM 已经先析构，这里访问的是已销毁的 std::mutex（UAF）
      std::lock_guard<std::mutex> lock(latch_);
      std::cout << "[UnsafeGuard] cleanup under bpm_latch_" << std::endl;
    }
  }
};
```
>可以明显发现`PageGuard`无法安全地持有它的生命周期，`PageGuard`在Drop()时需要这把锁去更新`ArcReplacer`的数据。
>一旦`PageGuard`的生命周期长于`BufferPoolManager`（一般来源于错误的代码或析构顺序），就会发生上述的UAF

### PageGuard的RAII封装

为了将单独将内存页的`并发安全读写 + 维护引用计数 + 自动释放锁 + 不会淘汰正在使用的BufferPage`这些需求单独抽象出来

bustub专门设计了PageGuard用来封装对Page进行操作时，需要管理的锁，线程安全等细节。它的生命周期默认小于`BufferPollManager`。

但“默认小于”只是约定，不是保证。上文的`UnsafeGuard`之所以会炸，是因为它裸引用了一把不属于自己的锁。bustub的解法是把所有权也表达出来:

```C++
struct SafeGuard {
  std::shared_ptr<FrameHeader> frame_;     // 帧活到最后一个 guard 结束
  std::shared_ptr<std::mutex> bpm_latch_;  // 全局锁同理
  bool active_{true};

  SafeGuard(std::shared_ptr<FrameHeader> frame, std::shared_ptr<std::mutex> latch)
      : frame_(std::move(frame)), bpm_latch_(std::move(latch)) {
    frame_->rwlatch_.lock_shared();    // 先拿到锁，才有资格读页面
    frame_->pin_count_.fetch_add(1);
  }

  ~SafeGuard() {
    if (active_) {
      frame_->pin_count_.fetch_sub(1);
      frame_->rwlatch_.unlock_shared();
      std::lock_guard<std::mutex> lock(*bpm_latch_);
      // 到这里才把 frame 交还给 replacer，成为可淘汰候选
    }
  }
};
```

那么顺序上的细节也就清楚了:

- 构造时先加锁，再`pin_count_++`。反过来就会留一个窗口，帧还没被pin住就可能被淘汰，守卫拿到的是一张已经换出去的页
- 析构时先`pin_count_--`，再解锁，最后才去碰`bpm_latch_`。前两步是页面级操作，不需要全局锁
- `shared_ptr`只保证锁对象本身不悬垂。guard还要回写`ArcReplacer_`，所以它引用的BPM也得一起延命，这才是两层`shared_ptr`真正的用处

### pin_count_ 为什么是 std::atomic

上文的`SafeGuard`里，`pin_count_`是直接`fetch_add`的，没有经过任何一把锁。这不是设计缺陷，而是它很难交给锁来管。

```C++
struct FrameHeader {
  std::shared_mutex rwlatch_;          // 保护页里的数据
  std::atomic<size_t> pin_count_{0};   // 原子引用
  std::atomic<bool> is_dirty_{false};
};
```

两个看起来可行的替代方案都不太成立:

- 交给`bpm_latch_`。guard的构造和析构在每次取页、放页时都会发生，把这些都塞进全局锁，分层就白做了
- 交给帧自己的`rwlatch_`。淘汰线程判断"这个帧能不能回收"时还没拿到页锁（拿到了就不用淘汰了），用页锁去保护pin，等于要求它先拿锁才能看到计数

所以这个计数器的归属虽然也是`Frame`，但它的读取者并不持有页锁，只能自己保证原子性。这是"锁粒度对齐数据归属"的一个边界情形: 数据归属清楚，不代表锁能覆盖到所有访问者。

不过`atomic`只解决"计数不撕裂、不丢更新"，不解决"看到0就拿来用"。淘汰时`pin_count_ == 0`的检查和后续的占用之间仍然有窗口，这一段还是要回到`bpm_latch_`里完成，或者拿到frame锁之后再复核一次。原子变量是让这个窗口不被计数器的读写本身放大，而不是让窗口消失。

### 锁顺序与死锁

分层换来了并行度，代价是可能出现嵌套获取。只要存在嵌套，就必须有全局的加锁顺序。这个实现里遵守的规则只有一条:

> 需要同时持有两把锁时，永远先`bpm_latch_`，再frame latch。任何“握着frame latch去拿`bpm_latch_`”的写法都是bug

```
      bpm_latch_  ─────────────── 外层: page_table_ / frames_ / ArcReplacer_
           │
           ├── FrameHeader#1.rwlatch_ ─┐
           ├── FrameHeader#2.rwlatch_  ├─ 内层: 页面数据，读读可并行
           └── FrameHeader#3.rwlatch_ ─┘
```

按这个顺序，外层永远是唯一入口，内层锁之间互不嵌套，形不成环，也就没有死锁。

反过来写就有问题了。线程A先拿`FrameHeader#1`的锁再去拿`bpm_latch_`，线程B先拿`bpm_latch_`再去拿`FrameHeader#1`的锁，两者各持一把等对方，标准的ABBA死锁。

还有两处容易忽略的隐式反向加锁:

- 持有frame latch时调用任何会碰`page_table_`或`ArcReplacer_`的函数，等于偷偷按反序加锁。这类计算要么在进临界区前做完，要么把结果传出去再处理
- 想把读guard原地升级成写guard，不要直接再`lock()`一次。`std::shared_mutex`不是递归锁，同一线程二次获取会直接卡死。正确做法是先释放读guard，再重新以写模式获取

这两点，三层结构就能既保住并行度，又不需要额外的死锁检测。

## 关系型数据库中的数据结构

在学习数据结构的时候都被告知过`B+树在数据库中被广泛使用`，也隐约能感觉到它通过某种方式索引了Page

所以这种数据结构是如何组织在磁盘上并实现[Relational Model](https://www.databricks.com/blog/what-is-a-relational-data-model)

### 关系模型

关系模型把数据看成一张张二维表，术语对应关系很简单：

- 关系（relation）= 表
- 元组（tuple）= 行，落盘后就是一条记录
- 属性（attribute）= 列，带类型约束
- 模式（schema）= 表的结构定义

但这只是逻辑视图。DBMS 不可能把整张表塞进内存，必须逐层映射到物理存储：

```
关系 table
  └─ 元组 tuple ──序列化──> 记录 record（定长头 + 变长字段）
       └─ 记录 ──装箱──> 页 page（固定大小的 slotted page）
            └─ 页 ──组织──> 堆文件 heap file / B+树索引
```

由此有三个结论：

- 表没有物理实体。它由一堆页组成，页里放记录，记录的字节布局由 schema 决定
- 记录不能跨页。页是磁盘 I/O 的最小单位，也是缓冲和加锁的基本粒度
- 想按主键找一行而不扫全表，就需要额外的结构把 key 映射到 `(page_id, slot)`，这正是 B+树的位置


### 最基本的控制单元：页

学 B+树时，记住的只有“靠降低树高减少查询次数，所以适合放在磁盘上”，但整个维护路径是模糊的。做完 [Project One](https://15445.courses.cs.cmu.edu/spring2026/project1/) 才会发现，前面的 Page、DiskManager、BufferPoolManager 都是在给这条路铺底座，而所有调度最终都落到同一个单位：页。

页是磁盘与内存之间搬运的最小单位（bustub 中为 `PAGE_SIZE`，默认 4KB），也是上一节映射链的终点：

- 页里装的是 tuple，也就是关系模型中的一行；一页可以装多条，一张表被切成多页，靠 `page_id` 定位
- 页内是 slotted page 布局：PageHeader 记元信息，slot array 存每条 tuple 的偏移与长度，tuple 从页尾向前生长，中间留空闲区

```
+----------------------------------+
| PageHeader (lsn, slot_count, ...)|
| slot[0] | slot[1] | ...          |
|            free space            |
| ... | tuple[n-1] | tuple[0]      |
+----------------------------------+
```

slot 这层间接很关键：页内整理碎片、移动 tuple 时只改 slot 里的偏移，外部的地址不受影响；删除也只是把 slot 标记失效。于是寻址方式统一成了 `RID = (page_id, slot_num)`，B+树节点里存的同样是 `page_id`。

索引要做的，就是把 key 映射到 `page_id`；B+树额外做的，是在这些页之间建立父子关系。

### 现有数据库的做法

上面这几件事并不是教学玩具，成熟系统里都能找到对应，只是叫法和取舍不同。

**页大小**：[PostgreSQL 固定 8KB（编译时可改）](https://www.postgresql.org/docs/current/storage-page-layout.html)，[InnoDB 默认 16KB（可设 4–64KB）](https://dev.mysql.com/doc/refman/8.4/en/innodb-file-space.html)，[SQLite 默认 4096 字节（512B–64KB）](https://www.sqlite.org/pragma.html#pragma_page_size)。页大一些，每页头开销被摊薄、I/O 次数变少；页小一些，读放大和锁冲突更轻。没有统一的解决方案，只是为了适配不同场景。

**slotted page**：PostgreSQL 的 [`ItemIdData`](https://www.postgresql.org/docs/current/storage-page-layout.html) 就是这里的 slot，每项 4 字节，记录 `(offset, length)`。文档特别说明 item identifier 在释放前不会移动，因此 `CTID = (page, item index)` 可以长期引用一行，即使 tuple 在页内被搬动。

**pin + 页锁两层**：PostgreSQL 访问共享缓冲区要先 pin（引用计数），再拿 buffer content lock（shared / share-exclusive / exclusive）。回收或压缩一页时，必须持有 exclusive 锁且观察到 pin count 为 1，否则说明还有人引用着页里的 tuple。这几乎是 `PageGuard` 里 `pin_count_` + `rwlatch_` 的同构设计，细节见 [buffer manager 的 README](https://raw.githubusercontent.com/postgres/postgres/master/src/backend/storage/buffer/README)。

**全局锁分片**：PostgreSQL 8.1 之前整个 buffer manager 共用一把 `BufMgrLock`，之后改成 `BufMappingLock`，8.2 起又按哈希拆成 `NUM_BUFFER_PARTITIONS` 份，只为减少常见路径上的争用（同上 README）；InnoDB 则允许[把 buffer pool 切成多个实例](https://dev.mysql.com/doc/refman/8.4/en/innodb-multiple-buffer-pools.html)，官方理由同样是多个线程读写缓存页时的 contention。

反例：SQLite 把锁放在文件级而不是页级，用 SHARED / RESERVED / EXCLUSIVE [整套文件锁](https://www.sqlite.org/lockingv3.html)来协调。它的目标场景是单机嵌入式，进程间竞争本来就少，页级锁的收益抵不过复杂度。所以“锁粒度对齐数据归属”还有后半句：粒度要匹配并发规模，不是越细越好。

对照下来，bustub 省掉的只是工程复杂度——用一把 `bpm_latch_` 代替分片的映射锁，用一把 `shared_mutex` 代替“pin + 内容锁 + share-exclusive”这一整套复杂内容。

## B+树中的并发锁控制

### 一次查询的上下文

B+ 树的每次操作都不是“读一个页”：先从 header 拿到 `root_page_id`，再从 root 一路走到 leaf，路径上每一页都要加锁，结束后再按相反顺序释放；如果中途分裂，还得回头改父节点。这些状态合起来就是一次操作的上下文。

bustub 把它收进 `Context`（`src/include/storage/index/b_plus_tree.h`），成员很少，但每一项都对应上面的某一步：

```C++
class Context {
  std::optional<WritePageGuard> header_page_;  // header 页写锁，操作期间一直持有
  page_id_t root_page_id_;                     // 缓存的根页号
  std::deque<WritePageGuard> write_set_;       // 本次写操作握住的页
  std::deque<ReadPageGuard> read_set_;         // 只读路径用
  auto IsRootPage(page_id_t id) -> bool { return id == root_page_id_; }
};
```

以 `Insert()` 为例，需要管理的页面正好是这个顺序：

- header page：存 `root_page_id`，根节点变化前必须先锁住它
- root page：遍历起点
- 若干 internal page：沿途的中间节点
- leaf page：真正插入的位置
- 分裂时的父节点：需要回写新的孩子指针

几个容易被忽略的细节：

- 用 `deque` 而不是 `vector`：guard 代表锁的所有权，容器扩容时不能搬家，而 `deque` 推入新元素不会让已有元素的地址失效
- guard 析构即放锁，所以 `Context` 析构时（正常返回还是中途 `return`）本次拿的锁会全部归还，不存在漏放的分支
- `header_page_` 是 `optional`：源码注释写得很直白，想统一解锁就把它置为 `nullopt`
- 只读操作只往 `read_set_` 里放，写操作才需要 `write_set_` 和 header 写锁

至于什么时候可以提前放锁，那是下一节的 crabbing 策略决定的。`Context` 只负责“这次操作碰过哪些页”，用来记录索引时的路径。

数据库里更通用的做法是 [B+ Tree Latch Crabbing](https://builddistributedsystem.com/tracks/indexer/tasks/task-11-2-5-lock-coupling)：乐观地只锁路径上少数节点，发现要分裂再退回悲观路径。一份简明实现可以参考 [btree 参考实现](https://github.com/jcsherin/btree/blob/main/src/bplustree.h)，具体的实现细节请阅读上面的博客说明。

