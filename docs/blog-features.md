# 博客特性文档

Geek's Tech Base - 基于 Zola 的技术博客，专注于底层系统、计算机架构与安全研究。

## 技术栈

| 组件 | 技术 |
|------|------|
| 静态生成器 | Zola v0.23.6 |
| 主题 | [still](https://github.com/wjianbo/zola-theme-still) |
| 托管平台 | GitHub Pages |
| CI/CD | GitHub Actions |
| 评论系统 | [Giscus](https://giscus.app/)（基于 GitHub Discussions） |

## 核心功能

### 内容管理

- **Markdown 写作**：所有文章使用 Markdown 编写，TOML 格式 frontmatter
- **标签系统**：文章通过 Zola taxonomies 分类（如 `libc`、`pwn`、`assembly`）
- **代码高亮**：Zola 内置 syntect，使用 Monokai 配色
- **数学公式**：KaTeX 自动渲染 `$...$` 与 `$$...$$`
- **Atom feed**：自动生成 `/atom.xml`

### 页面结构

| 页面 | 说明 |
|------|------|
| 首页 | 简介、社交链接、最新文章 |
| 文章列表 | `/posts/`，按日期倒序 |
| 文章 | 正文、标签、Giscus 评论、返回链接 |
| 标签 | `/tags/` 与 `/tags/<tag>/` |
| 关于 | `/me/` |
| 友链 | `/friends/` |

### 评论系统（Giscus）

- 基于 GitHub Discussions 的评论功能
- 支持点赞、嵌套回复、Markdown 格式
- 读者通过 GitHub 账号登录评论
- 主题跟随系统偏好（亮色/暗色）

### 设计风格

- still 主题的极简黑白排版
- 自动亮色 / 暗色配色
- 单栏阅读布局，响应式设计

## 项目结构

```
.
├── content/              # Markdown 文章与页面
│   ├── _index.md         # 首页简介
│   ├── me.md             # 关于页面
│   ├── friends.md        # 友链页面
│   └── posts/            # 博客文章
│       └── _index.md     # 文章列表配置
├── templates/            # 覆盖主题的模板
│   ├── base.html         # 基础布局（导航、KaTeX、页脚）
│   ├── index.html        # 首页（简介 + 最新文章）
│   ├── page.html         # 文章页（标签 + Giscus）
│   ├── taxonomy_list.html
│   └── taxonomy_single.html
├── static/               # 静态资源（图片、CSS、JS）
│   ├── css/extra.css
│   └── js/math.js
├── themes/still/         # 主题（git submodule）
├── config.toml           # 站点配置
└── .github/workflows/    # CI/CD 流水线
```

## 部署方式

通过 GitHub Actions 自动化部署：

1. 推送到 `master` 分支
2. 安装 Zola 0.23.6
3. 构建站点（`zola build`）
4. 部署到 GitHub Pages

## 撰写文章

在 `content/posts/` 目录下创建新文件，文件名使用 `YYYY-MM-DD-slug.md`：

```markdown
+++
title = "文章标题"
date = 2026-06-20

[taxonomies]
tags = ["标签1", "标签2"]

[extra]
author = "tuxnode"
+++

正文内容...
```

> `config.toml` 中的 `[slugify] paths = "off"` 和 `paths_keep_dates = true` 会让文章 URL 保持 `YYYY-MM-DD-slug` 形式，与旧站一致。

## 自定义配置

### 添加标签

在 frontmatter 的 `[taxonomies]` 中添加标签：

```toml
[taxonomies]
tags = ["libc", "pwn", "security"]
```

### 修改导航

编辑 `config.toml` 中的 `[[extra.menu]]`：

```toml
[[extra.menu]]
name = "posts"
url = "/posts/"
```

### 修改评论

编辑 `config.toml` 中的 `[extra.giscus]`。

### 修改样式

编辑 `static/css/extra.css` 添加站点级样式。主题样式由 `themes/still/sass/main.scss` 编译为 `main.css`。

## 相关链接

- **站点**：https://tuxnode.fun
- **仓库**：https://github.com/tuxnode/tuxnode.github.io
- **主题**：https://github.com/wjianbo/zola-theme-still
