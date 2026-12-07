<h1 align="center">Video remake</h1>

<h3 align="center">Remake any video with one sentence</h3>

<p align="center">Copy it frame for frame, or make your own like it, delivered as a complete, layered, editable video project.</p>

<p align="center">
  <a href="CHANGELOG.md"><img alt="version: 1.1.0" src="https://img.shields.io/badge/version-1.1.0-00bec8"></a>
  <a href="LICENSE"><img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-3f3f46"></a>
  <a href="#quick-start"><img alt="runs in: OpenFilm · any agent" src="https://img.shields.io/badge/runs%20in-OpenFilm%20%C2%B7%20any%20agent-18181b"></a>
</p>

<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><img src="docs/media/ad-compare.webp" alt="Left: the original, a creator straightening frizzy curls with a steam brush. Right: the remake, with a made-up creator and a made-up brush, shot for shot" width="548"></p>
<p align="center"><sub>Left: the original, <a href="https://www.youtube.com/watch?v=fiqE-ll7dUI">Luna Rey's steam brush ad</a> (YouTube, June 2026, 45.5M views).<br>Right: the remake, with a made-up person and product; its 25 shots keep the original's order, cuts and caption timing, every cut within a frame.</sub></p>

An open-source skill for AI agents. Install it in [OpenFilm](https://openfilm.dev) with one click and watch it render live; it works the same in Claude Code, Codex and any other agent.

## Why use it

- **One sentence is enough.** Say what you want. Measuring the original, planning, making and checking are left to it.
- **Any video.** Product ads, unboxings and reviews, launch films, brand films, app demos, talking-head explainers, science animations, screen-recorded tutorials, vlogs, travel edits cut to the beat, music videos, lyric videos, outfit transitions, animated shorts, title sequences, trailers… Landscape or vertical, a few seconds or a few minutes; filmed, hand-drawn, 3D or AI-generated.
- **Frame-accurate.** An agent watching a video on its own sees a few stills and hears nothing. This skill first measures every cut, each shot's camera, every caption line and every beat. The film is made to those numbers, then measured again beside the original.
- **A complete video project.** Not a flattened video: text, interfaces and charts are pages you can edit, captions are on a caption track, and your footage, your photos and generated shots each have a layer of their own. Open it in OpenFilm and change it; even an exact copy can take a new word or a new shot without being made again.
- **Make it once, use it many times.** Every run keeps a recipe. Another product, another language, ten at once: say "same as last time".

## What it can do

Any video can be the starting point: make your own like it with your content, or copy it exactly (when the original is yours). Below are the eight most common kinds, each with what to say.

| Scene | What you get | Videos people bring |
| --- | --- | --- |
| [Product ads and shop visits](#product-ads-and-shop-visits-the-one-that-sold-with-your-product-or-shop) | The one that sold, with your product or your shop | Product promos, unboxings and reviews, recommendations, shop visits |
| [Creator formats](#creator-formats-a-format-that-took-off-on-your-topic) | A format that took off, on your topic | Talking-head explainers, science animations, screen-recorded tutorials, faceless channels |
| [Beat sync and colour](#beat-sync-and-colour-just-the-one-trick-on-your-photos-and-footage) | Just the one trick, on your photos and footage | Beat-synced edits, colour grades, transitions, vlogs, birthday videos, music videos |
| [One into many](#one-into-many-other-languages-shapes-and-lengths-many-at-once) | Other languages, shapes and lengths, many at once | A film you have already made |
| [Launch and brand films](#launch-and-brand-films-the-one-that-made-you-want-one-for-your-product-or-app) | The one that made you want one, for your product or app | Product launches, app promos, brand films, title sequences |
| [Swap the person](#swap-the-person-the-one-in-the-video-becomes-you) | The person in the video becomes you | On-camera videos, outfit transitions |
| [Animated shorts](#animated-shorts-an-animation-that-took-off-telling-your-story) | An animation that took off, telling your story | Clay animation, 3D animation, anime-style shorts, AI comic dramas |
| [Breakdowns](#breakdowns-why-it-took-off-and-how-each-shot-is-made) | Why it took off, and how each shot is made | Any video you want to learn from |

## Quick start

**In OpenFilm:** open the Community, find **Video remake** under Skills and click **Install**. Drag a video into the chat or paste a link, and say what you want.

**In other agents (Claude Code, Codex and more):** with Node.js 22 or later and ffmpeg installed, run:

```sh
npx skills add openfilm/video-remake
```

Then give your agent the video file and say what you want. OpenFilm needs no separate install: the skill calls it when it needs to make, render and check the video project.

## The eight scenes

### Product ads and shop visits: the one that sold, with your product or shop

Seen a product video or a shop visit that sold like crazy? Make one for your product or your shop. The opening hook, the order of the shots, how the hands hold things, how the captions pop: all as in the original, with the product and the shop swapped for yours, from your own photos or footage. Photos move with the camera measured from the original. If someone is on camera, use footage you shot yourself or generate a made-up presenter, priced first and made only with your yes.

> Say: "Make one like this for my steam brush. The product photos are in assets; swap the presenter for a made-up one and keep everything else as it is."

<sub>Tested: an on-camera product promo with both the person and the product made up (the comparison at the top); a hand-held product promo with the product swapped; a hand-held product ad made from just five product photos.</sub>

### Creator formats: a format that took off, on your topic

An account often takes off on a format: the hook in the first three seconds, the look of the captions, how fast the pictures change. Follow the one that took off and talk about your own topic, on camera or not. Where there is a voice, the script and the voice-over come first, and the pictures follow the new words.

> Say: "Use this one's format for 'why planes don't fly in straight lines', 30 seconds, without me on camera."

<sub>Tested: a code-animated explainer, a 3D science animation, an on-camera explainer, a whiteboard explainer and a phone screen-recording tutorial, each on a new topic.</sub>

### Beat sync and colour: just the one trick, on your photos and footage

Some videos are good for one trick: the beat sync, the colour, the captions or the transitions. Learn just that and use it on your own photos and footage, from a trip, a birthday or an ordinary day; the cuts land on the original's beats, to the frame.

> Say: "Learn only this one's beat sync and colour, and cut my travel footage to 20 seconds."

<sub>Tested: an unboxing's editing pace, a music video's colour and beat sync, a caption style and a transition, each on the person's own footage; the pace from one video and the look from another.</sub>

### One into many: other languages, shapes and lengths, many at once

From a finished project, make an English version, a vertical version, a 15-second version: one for each platform and audience, or one for each product. All come from the same project and recipe, changing only what has to change.

> Say: "Make this vertical and 15 seconds, and an English version too."

<sub>Tested: an English version of a Chinese launch film; a vertical explainer recut as 20- and 15-second landscape versions; when the original may be used, an exact copy, frame for frame.</sub>

### Launch and brand films: the one that made you want one, for your product or app

The launch film, brand film or title sequence that made you think "I want one of those": make yours like it. Interfaces, text and charts become pages you can edit, and every transition lands on the same moment as in the original.

> Say: "Make a 30-second launch film for my app like this one. Draw the interface yourself."

<sub>Tested: a UI motion promo, a SaaS promo and an After Effects title template, each turned into a new app or title.</sub>

### Swap the person: the one in the video becomes you

In a video you love, put yourself, your model or a character you designed in the lead, with the original's moves and shots. Real people are generated with Wan 3.0, priced first and made only with your yes, and only faces you have the right to use.

> Say: "Put me in place of the person in this one. My photo is assets/me.jpg; keep everything else as it is."

<sub>Tested: an on-camera video with the person swapped for the one in a photo; an overhead outfit change with a woman swapped for a man.</sub>

### Animated shorts: an animation that took off, telling your story

Clay, 3D, anime, or the AI comic dramas taking off right now: follow its storyboard, pace and style to tell your story, with a character you designed in the lead. Shots that have to be generated are priced first and made only with your yes.

> Say: "Make one like this clay animation, with the girl I drew in the lead. The picture is in assets."

<sub>Tested: a clay and paper animation, with a newly designed character in the lead.</sub>

### Breakdowns: why it took off, and how each shot is made

No film, just the breakdown. You get a report worth keeping: the measured numbers and why it works, a storyboard of every shot, each part's moment and purpose, every shot's picture and camera, how to make each part again in OpenFilm, and a recipe to follow straight away.

> Say: "Why did this one take off? Break it down for me; I want to make one like it."

<sub>Tested: a product launch film, a two-person talk with interfaces, a 3D science animation, a filmed unboxing and an on-camera explainer.</sub>

## How it works

Five steps, each done to measured numbers, not guesses.

<p align="center">
  <img src="skills/video-remake/media/how-en.webp" alt="Five steps: measure, understand what you want, one plan, build the project in layers, check side by side">
  <br><sub>Five steps: measure, understand what you want, one plan, build the project in layers, check side by side</sub>
</p>

1. **Measure.** Read the original: every cut, to the frame; each shot's camera; the text on screen; voice, music and beat; and whether each shot is best made again as a page, from footage or generated. Then draw a storyboard of every shot.
2. **Understand what you want.** Your content in its place, an exact copy, just one trick, or only a breakdown: said back to you in one sentence.
3. **One plan.** How many seconds each part runs, what the viewer sees, what stays and what becomes yours; anything paid is priced first.
4. **Build the project in layers.** On top, pages of text, interfaces, charts and motion, with captions on the caption track. Beneath them, in order: your footage, your photos moved with the original's camera, and generated shots last. Each layer can be changed on its own.
5. **Check side by side.** The opening and a few key moments are watched beside the original; cut offsets, the picture, the captions and the sound are measured one by one, and it checks that nothing of the original is left in the film.

You get an OpenFilm video project, a side-by-side video against the original, and a recipe. Next time, say "same as last time" and it starts from the recipe.

## How accurate is it

The measuring was first tried on clips with known answers, and comes out almost exactly right:

- A pan of −19.8% of the frame is measured as −19.81%.
- A 1.2× push-in is measured as 1.188×.
- Cuts land on the frame.
- Where a voice speaks was found right on all ten reference videos, checked against a speech transcriber.

The skill has been tested on 33 kinds of request; what was tested is listed under each scene.

## FAQ

<details><summary><b>Can it do any video?</b></summary>

Yes. It learns how the video is made: the pace, the shots, the camera, the type, the rise and fall of the sound. The original's footage, music, people and brand still belong to its maker, and your version carries your content. It uses the original's own pictures or sound only when the original is yours.

</details>
<details><summary><b>What is the video project it delivers?</b></summary>

An OpenFilm project folder: `film.html` is the film itself; text, interfaces and charts are web pages, and captions are a caption track; your footage, photos and generated shots are in `assets/`, and the recipe is in `references/`. Open it in OpenFilm to change anything, with a version history, and export an MP4 when you are done.

</details>
<details><summary><b>What does it cost?</b></summary>

The skill is free. Pages, your footage and your photos cost nothing to render; only shots that have to be generated cost money, priced first and made only with your yes.

</details>
<details><summary><b>How long does it take?</b></summary>

Measuring takes seconds. A whole video takes from twenty minutes to two or three hours, depending on its length and how many shots have to be made new.

</details>
<details><summary><b>Which model?</b></summary>

The skill was developed and tested with Claude Opus 5.5 as the agent, and every example here was made with it. A weaker model follows the same steps and makes a weaker film.

</details>
<details><summary><b>Does it need OpenFilm?</b></summary>

Yes, OpenFilm 0.5.4 or later. It delivers an OpenFilm video project, rendered and checked by OpenFilm. Install it in OpenFilm and it is ready to use; in another agent, the skill calls OpenFilm itself when it needs it, with nothing else to install.

</details>
<details><summary><b>What languages does it speak?</b></summary>

Ask in any language; it answers in yours.

</details>

## Credits

Under each comparison is where its original came from. The originals belong to their makers and are shown here only for comparison. If you made one and would rather it were not here, [open an issue](https://github.com/openfilm/video-remake/issues) and we will take it down right away. Measuring runs on [FFmpeg](https://ffmpeg.org).

## License

[MIT](LICENSE).
