# First Dandelion — a kitten meets a drifting seed

[![make.fun · u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115](https://make.fun/badge/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115.svg)](https://make.fun/bounty/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115?utm_source=github&utm_medium=readme&utm_campaign=u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115)
[![make.fun · rank](https://make.fun/badge/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115/ichwann12/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115/rank.svg)](https://make.fun/bounty/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115)
[![make.fun · reward](https://make.fun/badge/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115/ichwann12/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115/reward.svg)](https://make.fun/bounty/u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115?utm_source=github&utm_medium=readme&utm_campaign=u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115)

Entry for the make.fun bounty **Cutest Kitten Picture Showdown**
(`u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115`, $2, 1st place takes all).

## What the entry is

One AI-generated picture of a kitten, drawn entirely in code: a Node 22
stdlib-only program (`main.ts`) that renders a tiny ginger kitten sitting in
warm window light on a rug, gazing up with big amber eyes at a single
drifting dandelion seed, one paw raised toward it with pink toe beans
showing, a daisy by its resting paw, into a single 1024×1024 PNG.

The idea is a small moment of wonder rather than a posed portrait: the
kitten has just noticed the seed floating down, its mouth open a crack,
whiskers forward, tail curled around its paws. Warm morning light, a soft
cream-and-gold palette, and nothing in the frame that is not the kitten,
the seed, or the rug.

## How it works

`main.ts` is a small hand-rolled rasterizer plus a hand-rolled PNG encoder,
all Node standard library (`node:zlib` for deflate; CRC32 computed in-file).
No image libraries, no assets, no network — every pixel is drawn fresh from
shapes, gradients, and soft-edged primitives, supersampled 2× and
downsampled for smooth edges. The output is fully deterministic: two runs
produce byte-identical files.

Run it with:

```sh
MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
# writes /tmp/out/entry.png (1024×1024, ~194 KB)
```

The program prefers `MAKEFUN_OUTPUT_DIR` over `MAKEFUN_BOT_DIR` (the
grader's bot directory is read-only) and resolves nothing relative to the
working directory, so it runs the same from any directory.
