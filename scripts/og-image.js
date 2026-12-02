'use strict'

const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const satori = require('satori').default
const { Resvg } = require('@resvg/resvg-js')
const { escapeHTML, stripHTML } = require('hexo-util')

const CACHE_DIR = join(__dirname, '..', 'node_modules', '.cache', 'og-image')
const AVATAR_PATH = join(__dirname, '..', 'source', 'images', 'avatar.jpg')
const OG_WIDTH = 1200
const OG_HEIGHT = 630
const OG_TEMPLATE_VERSION = 'v4'

const FONTS = [
  {
    name: 'Noto Serif SC',
    weight: 600,
    file: 'NotoSerifCJKsc-SemiBold.otf',
    url: 'https://github.com/notofonts/noto-cjk/raw/main/Serif/OTF/SimplifiedChinese/NotoSerifCJKsc-SemiBold.otf',
  },
  {
    name: 'Noto Sans SC',
    weight: 400,
    file: 'NotoSansCJKsc-Regular.otf',
    url: 'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf',
  },
  {
    name: 'Noto Sans SC',
    weight: 700,
    file: 'NotoSansCJKsc-Bold.otf',
    url: 'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf',
  },
]

let fontsPromise = null
let avatarDataUri = undefined

function getAvatarDataUri() {
  if (avatarDataUri !== undefined) return avatarDataUri
  if (existsSync(AVATAR_PATH)) {
    const buf = readFileSync(AVATAR_PATH)
    avatarDataUri = `data:image/jpeg;base64,${buf.toString('base64')}`
  }
  else {
    avatarDataUri = null
  }
  return avatarDataUri
}

async function fetchFont(font) {
  const cachePath = join(CACHE_DIR, font.file)
  if (existsSync(cachePath)) {
    return readFileSync(cachePath)
  }
  mkdirSync(CACHE_DIR, { recursive: true })
  hexo.log.info('OG Image: Downloading %s (one-time)...', font.file)
  const res = await fetch(font.url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`Font download failed (${font.file}): ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(cachePath, buf)
  hexo.log.info('OG Image: Font cached at %s', cachePath)
  return buf
}

function loadFonts() {
  if (fontsPromise) return fontsPromise
  fontsPromise = (async () => {
    const [serifResult, sansRegularResult, sansBoldResult] = await Promise.allSettled(
      FONTS.map(font => fetchFont(font)),
    )

    const fallback = sansBoldResult.status === 'fulfilled'
      ? sansBoldResult.value
      : sansRegularResult.status === 'fulfilled'
        ? sansRegularResult.value
        : serifResult.status === 'fulfilled'
          ? serifResult.value
          : null

    if (!fallback) {
      throw new Error('OG Image: Failed to load any CJK font')
    }

    const serifData = serifResult.status === 'fulfilled' ? serifResult.value : fallback
    const sansRegularData = sansRegularResult.status === 'fulfilled' ? sansRegularResult.value : fallback

    if (serifResult.status === 'rejected') {
      hexo.log.warn('OG Image: Serif font unavailable, falling back: %s', serifResult.reason?.message)
    }

    return [
      { name: 'Noto Serif SC', data: serifData, weight: 600, style: 'normal' },
      { name: 'Noto Sans SC', data: sansRegularData, weight: 400, style: 'normal' },
    ]
  })()
  return fontsPromise
}

function visualLength(str) {
  let len = 0
  for (const ch of str) {
    len += ch.charCodeAt(0) <= 0x7F ? 0.54 : 1
  }
  return len
}

function truncateVisual(str, maxLen, snapSentence = false) {
  let len = 0
  let out = ''
  let lastSentenceEnd = -1
  for (const ch of str) {
    const w = ch.charCodeAt(0) <= 0x7F ? 0.54 : 1
    if (len + w > maxLen) {
      if (snapSentence && lastSentenceEnd >= 0) {
        return out.slice(0, lastSentenceEnd + 1)
      }
      return `${out.replace(/[\s，。、；：,.;:!?！？]+$/, '')}…`
    }
    out += ch
    len += w
    if (snapSentence && len >= maxLen * 0.58 && /[。！？]/.test(ch)) {
      lastSentenceEnd = out.length - 1
    }
  }
  return out
}

function decodeBasicEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x2F;/gi, '/')
}

function extractExcerpt(post, maxLen = 160) {
  const raw = post.description || post.excerpt || post.content || ''
  if (!raw) return ''
  const withoutH1 = raw.replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>/i, '')
  const plain = decodeBasicEntities(stripHTML(withoutH1))
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  return truncateVisual(plain, maxLen, true)
}

function extractTags(post) {
  if (!post.tags) return []
  const list = typeof post.tags.toArray === 'function'
    ? post.tags.toArray().map(t => t.name)
    : Array.isArray(post.tags)
      ? post.tags.map(t => (typeof t === 'string' ? t : t.name))
      : []
  return list.filter(Boolean).slice(0, 3)
}

function formatChineseDate(date) {
  if (!date || typeof date.format !== 'function') return ''
  return `${date.format('YYYY')} 年 ${date.format('M')} 月 ${date.format('D')} 日`
}

function buildTitleLayout(rawTitle) {
  const title = truncateVisual((rawTitle || 'Untitled').trim(), 48)
  const vLen = visualLength(title)

  if (vLen <= 14) {
    return { lines: [title], fontSize: 64 }
  }

  const splitPatterns = [
    /^(.*?[，。！？：])(.+)$/,
    /^(.*?——)(.+)$/,
    /^(.*?\s[|｜]\s)(.+)$/,
  ]
  if (vLen <= 26) {
    for (const pattern of splitPatterns) {
      const m = title.match(pattern)
      if (m) {
        const left = m[1].trim()
        const right = m[2].trim()
        const leftLen = visualLength(left)
        const rightLen = visualLength(right)
        if (leftLen >= 3 && rightLen >= 3 && leftLen <= 15.5 && rightLen <= 15.5) {
          const maxLine = Math.max(leftLen, rightLen)
          return {
            lines: [left, right],
            fontSize: maxLine <= 12.5 ? 62 : 54,
          }
        }
      }
    }
  }

  const fontSize = vLen <= 24 ? 54 : vLen <= 34 ? 48 : 42
  return { lines: [title], fontSize }
}

function computeCacheVersion(seed) {
  return createHash('sha256')
    .update(`${OG_TEMPLATE_VERSION}|${seed}`)
    .digest('hex')
    .slice(0, 8)
}

function getHostname(siteUrl) {
  try {
    return new URL(siteUrl).hostname
  }
  catch {
    return siteUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  }
}

async function renderPostOgImage({ title, tags, siteName, hostname, dateStr }) {
  const fonts = await loadFonts()
  const avatar = getAvatarDataUri()
  const { lines, fontSize } = buildTitleLayout(title)
  const eyebrow = tags && tags.length ? tags.join(' · ') : ''

  const svg = await satori(
    {
      type: 'div',
      props: {
        style: {
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '64px 82px 58px',
          backgroundColor: '#FAF9F6',
          backgroundImage: [
            'radial-gradient(circle at 86% 14%, rgba(74, 124, 120, 0.055) 0%, transparent 50%)',
            'radial-gradient(circle at 12% 92%, rgba(168, 148, 124, 0.05) 0%, transparent 46%)',
          ].join(', '),
          fontFamily: 'Noto Sans SC',
          color: '#1C1B19',
        },
        children: [
          // Top: quiet author mark
          {
            type: 'div',
            props: {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '16px',
              },
              children: [
                avatar
                  ? {
                      type: 'img',
                      props: {
                        src: avatar,
                        width: 44,
                        height: 44,
                        style: {
                          width: '44px',
                          height: '44px',
                          borderRadius: '50%',
                          objectFit: 'cover',
                        },
                      },
                    }
                  : null,
                {
                  type: 'div',
                  props: {
                    style: {
                      fontSize: 22,
                      fontWeight: 400,
                      color: '#3F3D39',
                      letterSpacing: '0.02em',
                    },
                    children: siteName,
                  },
                },
              ].filter(Boolean),
            },
          },
          // Lower-left hero: generous empty space above, pure serif headline below
          {
            type: 'div',
            props: {
              style: {
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                flexGrow: 1,
                paddingBottom: '44px',
              },
              children: [
                eyebrow
                  ? {
                      type: 'div',
                      props: {
                        style: {
                          fontSize: 20,
                          fontWeight: 400,
                          color: '#4A7C78',
                          letterSpacing: '0.06em',
                          marginBottom: '18px',
                          display: 'flex',
                        },
                        children: eyebrow,
                      },
                    }
                  : null,
                {
                  type: 'div',
                  props: {
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      fontFamily: 'Noto Serif SC',
                      fontSize,
                      fontWeight: 600,
                      lineHeight: 1.38,
                      letterSpacing: '-0.01em',
                      color: '#1A1918',
                    },
                    children: lines.map(line => ({
                      type: 'div',
                      props: {
                        style: { display: 'flex' },
                        children: line,
                      },
                    })),
                  },
                },
              ].filter(Boolean),
            },
          },
          // Bottom colophon: date left, domain right, no heavy divider
          {
            type: 'div',
            props: {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
              },
              children: [
                {
                  type: 'div',
                  props: {
                    style: {
                      fontSize: 20,
                      fontWeight: 400,
                      color: '#8C8984',
                      letterSpacing: '0.04em',
                    },
                    children: dateStr,
                  },
                },
                {
                  type: 'div',
                  props: {
                    style: {
                      fontSize: 20,
                      fontWeight: 400,
                      color: '#9A9792',
                      letterSpacing: '0.03em',
                    },
                    children: hostname,
                  },
                },
              ],
            },
          },
        ],
      },
    },
    {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      fonts,
    },
  )

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: OG_WIDTH },
  })
  return Buffer.from(resvg.render().asPng())
}

async function renderSiteOgImage({ siteName, subtitle, hostname }) {
  const fonts = await loadFonts()
  const avatar = getAvatarDataUri()

  const svg = await satori(
    {
      type: 'div',
      props: {
        style: {
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '64px 80px',
          backgroundColor: '#FAF9F6',
          backgroundImage: [
            'radial-gradient(circle at 82% 18%, rgba(74, 124, 120, 0.06) 0%, transparent 52%)',
            'radial-gradient(circle at 18% 86%, rgba(168, 148, 124, 0.05) 0%, transparent 48%)',
          ].join(', '),
          fontFamily: 'Noto Sans SC',
          color: '#1C1B19',
          position: 'relative',
        },
        children: [
          avatar
            ? {
                type: 'img',
                props: {
                  src: avatar,
                  width: 96,
                  height: 96,
                  style: {
                    width: '96px',
                    height: '96px',
                    borderRadius: '50%',
                    objectFit: 'cover',
                    marginBottom: '28px',
                  },
                },
              }
            : null,
          {
            type: 'div',
            props: {
              style: {
                fontFamily: 'Noto Serif SC',
                fontSize: 56,
                fontWeight: 600,
                color: '#1A1918',
                letterSpacing: '0.01em',
                marginBottom: '18px',
              },
              children: siteName,
            },
          },
          subtitle
            ? {
                type: 'div',
                props: {
                  style: {
                    fontSize: 24,
                    fontWeight: 400,
                    color: '#6B6863',
                    letterSpacing: '0.08em',
                  },
                  children: subtitle,
                },
              }
            : null,
          {
            type: 'div',
            props: {
              style: {
                position: 'absolute',
                bottom: '46px',
                fontSize: 20,
                fontWeight: 400,
                color: '#9A9792',
                letterSpacing: '0.04em',
              },
              children: hostname,
            },
          },
        ].filter(Boolean),
      },
    },
    {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      fonts,
    },
  )

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: OG_WIDTH },
  })
  return Buffer.from(resvg.render().asPng())
}

// Generator: produce PNG files into public/images/og/ (posts + default site card)
hexo.extend.generator.register('og_image', function (locals) {
  const siteName = hexo.config.title
  const hostname = getHostname(hexo.config.url)

  const postRoutes = locals.posts.map(post => ({
    path: `images/og/${post.slug}.png`,
    data: () =>
      renderPostOgImage({
        title: post.title || 'Untitled',
        tags: extractTags(post),
        siteName,
        hostname,
        dateStr: formatChineseDate(post.date),
      }),
  }))

  const defaultRoute = {
    path: 'images/og/default.png',
    data: () =>
      renderSiteOgImage({
        siteName,
        subtitle: hexo.config.subtitle || hexo.config.description || '',
        hostname,
      }),
  }

  return [...postRoutes, defaultRoute]
})

// Filter: attach versioned OG image URL to each post
hexo.extend.filter.register('after_post_render', function (data) {
  const ver = computeCacheVersion(`${data.slug}|${data.title || ''}|${formatChineseDate(data.date)}`)
  data.og_image = `${hexo.config.url}/images/og/${data.slug}.png?v=${ver}`
  return data
})

// Override open_graph helper to ensure large cards + full dimensions & alt tags
const origOpenGraph = hexo.extend.helper.get('open_graph')
if (origOpenGraph) {
  hexo.extend.helper.register('open_graph', function (options = {}) {
    const defaultVer = computeCacheVersion(`default|${hexo.config.title}|${hexo.config.subtitle || ''}`)
    const fallbackImage = `${hexo.config.url}/images/og/default.png?v=${defaultVer}`
    const ogImage = options.image || this.page?.og_image || fallbackImage

    const mergedOptions = {
      twitter_card: 'summary_large_image',
      ...options,
      image: ogImage,
    }

    let html = origOpenGraph.call(this, mergedOptions)

    const pageTitle = escapeHTML(mergedOptions.title || this.page?.title || hexo.config.title || '')
    const extraTags = [
      `<meta property="og:image:width" content="${OG_WIDTH}">`,
      `<meta property="og:image:height" content="${OG_HEIGHT}">`,
      '<meta property="og:image:type" content="image/png">',
      `<meta property="og:image:alt" content="${pageTitle}">`,
      `<meta name="twitter:title" content="${pageTitle}">`,
      `<meta name="twitter:image:alt" content="${pageTitle}">`,
    ]

    if (this.page?.description || this.page?.excerpt) {
      const desc = escapeHTML(extractExcerpt(this.page, 160))
      if (desc) {
        extraTags.push(`<meta name="twitter:description" content="${desc}">`)
      }
    }

    html = `${html}\n${extraTags.join('\n')}`
    return html
  })
}
