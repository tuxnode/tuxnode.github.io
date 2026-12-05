# Geek's Tech Base

专注于底层系统、计算机架构与安全研究的个人技术博客。

基于 [Zola](https://www.getzola.org/) 和 [still](https://github.com/wjianbo/zola-theme-still) 主题构建。

## 技术栈

| 组件 | 技术 |
|------|------|
| 静态生成器 | [Zola](https://www.getzola.org/) v0.23.6 |
| 主题 | [zola-theme-still](https://github.com/wjianbo/zola-theme-still) |
| 托管平台 | GitHub Pages |
| CI/CD | GitHub Actions |
| 评论系统 | [Giscus](https://giscus.app/)（基于 GitHub Discussions） |

## 特性

- Markdown 内容管理，TOML frontmatter，支持标签分类
- 代码高亮（Zola 内置 syntect，Monokai 配色）
- 自动亮/暗色配色，响应式排版
- Giscus 评论系统（基于 GitHub Discussions）
- KaTeX 数学公式渲染
- Atom feed、sitemap、robots.txt
- GitHub Actions 自动部署

**[查看完整特性文档](docs/blog-features.md)**

## 快速开始

```bash
# 安装 Zola（macOS）
brew install zola

# 初始化主题子模块
git submodule update --init --recursive

# 本地预览
zola serve

# 打开 http://127.0.0.1:1111
```

## 构建

```bash
zola build
```

构建产物位于 `public/`。

## 许可证

MIT
