# Steeefanie Personal Site

English | [简体中文](README-CN.md)

A statically generated, multilingual personal website for essays, projects, recipes, and small online tools. It is built with Astro and publishes separate Simplified Chinese, Traditional Chinese (Taiwan), and English pages.

## Features

- Essays, project notes, and recipes backed by Astro Content Collections.
- Independent `/zh-cn/`, `/zh-tw/`, and `/en/` routes with localized content and interface copy.
- A language gateway at `/` that respects an explicit user preference first, then the browser language, and finally falls back to Simplified Chinese.
- Local search across all three languages’ titles, summaries, tags, and project technology stacks, with bounded English fuzzy matching and results displayed in the current language.
- Recipe category filters, compact icon/list views with a one-year view-preference cookie, and client-side list pagination. Previous/next links follow the entry category and run from newer to older content.
- Shared 256×256 transparent WebP recipe icons, including Alpha-aware detail-page alignment.
- Responsive typography for headings, body text, labels, navigation, and tools.
- Responsive navigation, light and dark themes, VS Code Light+/Dark+ code highlighting, visible keyboard focus, and reduced-motion support.
- A floating, resizable table of contents for long essays, project pages, and generated test reports. It docks as a static glass rail only when sufficient space and clearance remain, and falls back to a refractive overlay otherwise.
- GitHub Discussions-powered guestbook and article comments, shared by all language versions of the same content.
- An in-browser fuse-bead pattern generator with guarded asynchronous image processing and request cancellation.
- Static site output with no application database or server runtime requirement. The fuse-bead generation API is deployed separately.

## Technology

- [Astro](https://astro.build/) 7
- TypeScript 6
- Tailwind CSS 4
- Astro Content Collections
- Markdown and MDX

## Routes and language preference

```text
/                                 Language gateway
/zh-cn/                           Simplified Chinese home
/zh-cn/blog/                      Simplified Chinese essays
/zh-cn/projects/                  Simplified Chinese projects
/zh-cn/recipes/                   Simplified Chinese recipes
/zh-cn/services/fuse-bead-generator/
/zh-tw/...                        Traditional Chinese (Taiwan)
/en/...                           English
/search-index.json                Shared local-search index
```

All public content pages require a language prefix. Legacy unprefixed content routes are intentionally not generated or redirected.

The root gateway selects a destination in this order:

1. The `steeefanie_locale` first-party cookie set by an explicit language-menu choice.
2. `navigator.languages` / the browser language preference.
3. `/zh-cn/` as the fallback.

Automatic browser detection is not written to the cookie. Explicit locale URLs always take precedence, so opening an `/en/...` URL remains English regardless of the stored preference. The cookie stores only `zh-cn`, `zh-tw`, or `en`, uses `SameSite=Lax`, applies to the whole site, and expires after one year.

Each localized page emits its own canonical URL, reciprocal `hreflang` links, localized Open Graph metadata, and the corresponding HTML `lang`. The root gateway is the `x-default` target for home pages; other content uses the Simplified Chinese version as its fallback.

## Repository structure

```text
public/                         Static files copied as-is
src/
├─ assets/                      Build-managed article assets
├─ components/                  Reusable UI and interaction components
├─ content/
│  ├─ blog/{zh-CN,zh-TW,en}/
│  ├─ projects/{zh-CN,zh-TW,en}/
│  └─ recipes/{zh-CN,zh-TW,en}/
├─ layouts/                     Shared HTML document layout
├─ lib/                         Content pairing, routing, and utilities
├─ pages/                       Root gateway, localized route generator, and JSON endpoints
├─ scripts/                     Client-side interaction and tool logic
├─ styles/                      Design tokens and shared styles
└─ views/                       Reusable page implementations rendered by locale routes
services/                       Separately deployed service code
docs/                           Design specification and maintenance guides
```

The three language files for one content item must use the same filename. That filename is the stable slug used to pair translations and generate equivalent URLs.

## Local development

Requirements: Node.js 22.12 or later and pnpm 11.

Use this checkout for development, previews, commits, and pushes; no secondary Git directory or file synchronization is required. Text files use LF through `.gitattributes`, with CRLF reserved for `.bat` and `.cmd` scripts.

```bash
pnpm install
pnpm dev
```

The default development URL is `http://localhost:4321`. Opening `/` performs the same language selection used in production; use `/zh-cn/`, `/zh-tw/`, or `/en/` to inspect a language directly.

## Validation and build

```bash
pnpm check
pnpm build
pnpm preview
```

The static output is written to `dist/`. A successful build should contain all three locale directories and should not contain unprefixed `blog`, `projects`, `recipes`, or `services` pages.

## Content rules

- Content metadata is validated by Astro Content Collections.
- Every published item must provide matching `zh-CN`, `zh-TW`, and `en` files.
- Traditional Chinese content is localized for Taiwan rather than generated by mechanical character conversion.
- Page titles are generated by the view templates; article Markdown/MDX should normally begin with level-two headings.
- Shared project images belong in `src/assets/projects/`; compressed recipe icons belong in `public/images/recipes/`. Keep recipe source PNGs and temporary editing documents outside the repository.
- Each recipe uses the same icon URL in all three language files. Image updates must also refresh the Alpha bounds in `src/lib/recipe-image-left-insets.json`; detail pages use the visible left edge and a fixed 32px gap after the visible right edge.
- Recipe steps use ordered lists. Cocktail glass recommendations precede ingredients; notes follow the method as unindented paragraphs.
- Never commit passwords, access tokens, private data, or production secrets.

Comments and guestbook entries are public GitHub Discussions. Language prefixes are removed from the stable discussion identifier so that the three localized URLs share one discussion.

See [the design specification](docs/design-system.md) and [the maintenance guides](docs/learning/README.md) for the full project conventions.

See the [AI report service guide](services/four_elements_api/README.md) for the DeepSeek key placeholder, backend setup, and deployment configuration.
