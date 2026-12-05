# AGENTS.md

## What This Is

Zola-based personal blog (tuxnode.fun) focused on low-level systems, architecture, and security. Not an application — it's a content site with a theme.

## Essential Commands

```bash
# First-time setup (theme is a git submodule)
git submodule update --init --recursive

# Local dev server (http://127.0.0.1:1111)
zola serve

# Production build (what CI runs)
zola build

# Internal link / template check (external links are handled by lychee)
zola check --skip-external-links

# Link check (what CI runs); needs lychee >= 0.24
lychee --root-dir "$PWD/static" './content/**/*.md'
```

**Zola version**: 0.23.6. CI pins this version in `.github/workflows/zola.yaml`.

## Key Gotchas

- **Theme is a submodule**: `themes/still` must be initialized before build. If `zola build` fails with a missing theme, run `git submodule update --init --recursive`.
- **Theme is upstream**: avoid editing `themes/still`. Site overrides live in `templates/`, `static/`, and `config.toml`.
- **No lint/test/typecheck**: This is a blog. Verify changes with `zola build` (or `zola serve`) and visual inspection. `zola check --skip-external-links` and the lychee workflow are the closest thing to tests.
- **Dead links go to issue #4**: Every push to `master` touching `content/`, `.lychee.toml` (plus any PR) runs lychee on `content/**/*.md` and overwrites the body of issue #4 with the current dead-link report. It never blocks the Pages deploy. 403/429 count as reachable (anti-bot / rate limiting), see `.lychee.toml`.
- **`.zola_build.lock`** is ignored in git. Delete it if Zola complains about a stale lock.
- **URLs are intentionally frozen**: `config.toml` sets `[slugify] paths = "off"` and `paths_keep_dates = true` so existing post URLs keep their `YYYY-MM-DD-slug` form. Don't rename posts or change these settings without adding redirects/aliases.

## Content Structure

- Posts live in `content/posts/` as Markdown with TOML frontmatter (`+++`)
- Filename convention: `YYYY-MM-DD-slug.md`
- Required frontmatter fields: `title`, `date`
- Tags use Zola taxonomies:

```toml
+++
title = "Post title"
date = 2026-11-21

[taxonomies]
tags = ["cpp", "async"]

[extra]
author = "tuxnode"
+++
```

- `content/posts/_index.md` controls post sorting (`sort_by = "date"`).
- `content/_index.md` is the homepage intro. The site's `templates/index.html` lists the latest posts below it.
- Root pages `content/me.md` and `content/friends.md` render through `templates/page.html`.
- If a post needs a URL that doesn't match the filename, set `path = "posts/..."` in frontmatter (see `2026-06-08-assembly_zh_CN.md`).

## Templates & Assets

- Site templates override the theme: `templates/base.html`, `index.html`, `page.html`, `taxonomy_list.html`, `taxonomy_single.html`.
- `templates/index.xml` mirrors the Atom template so the old `/index.xml` feed URL keeps working alongside `/atom.xml`.
- `templates/base.html` adds the top navigation, feeds, KaTeX, and the site footer around the theme layout.
- `templates/page.html` adds tags and Giscus comments for posts.
- `static/css/extra.css` holds site-specific styles (nav, tags, comments).
- `static/js/math.js` initializes KaTeX auto-render.
- `static/tags/io_uring/index.html` is a redirect for the old tag URL; leave it alone unless tag slugs change.

## Configuration

- Site config: `config.toml`
- Theme: `still`
- Taxonomies: `tags`
- Giscus settings live under `[extra.giscus]`
- Navigation links live under `[[extra.menu]]`
- Syntax highlighting: `[markdown.highlighting] theme = "monokai"`

## Deployment

Push to `master` triggers GitHub Actions → Zola build → deploy to GitHub Pages. No manual deploy steps.

## Migration Note

This site was migrated from Hugo + digio-theme to Zola + still. Hugo-specific files (`hugo.toml`, `layouts/`, `archetypes/`, Hugo theme submodules) were removed. Post URLs, tags, Giscus config, and static assets were preserved where possible.
