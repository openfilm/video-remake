---
name: video-remake
description: "Make a video from a reference video in OpenFilm: the same video carrying the person's own content (their product, app, people, words, topic, footage, brand), an exact copy, only some of it learned (its pace and cuts, captions, colour, titles, camera, music beat), several references mixed, another length, shape or language, many versions from one reference (products, hooks, languages), a small change to their own finished film, or a plain breakdown of why it works and how it was made. Use whenever the person gives a video, as a file or a link, to copy, follow, learn from, sell with or take apart (复刻, 照着做, 做个同款, 一模一样, 换成我的产品/我的人/我的 App, 带货, 学它的节奏/字幕/调色/运镜, 拆解, 拉片, 为什么好看, 英文版, 多做几条, 照上次那个)."
---

# Make it from a reference

A remake keeps what makes the reference work and gives it the person's content. Each moment does for the viewer what
the reference's did there, now about their subject, in a form that fits it; each moment lands when it should; the look
is as rich as the reference's; every part stays editable. Copying the reference's own story,
product or jokes is not a remake, and neither is a cheaper look.

It is made in OpenFilm. Outside OpenFilm's own app, unless OpenFilm's skills are already here, run
`npx -y openfilm@latest` first and follow what it prints: how to work with the person, and OpenFilm's own skills (how a
film is made, its media, its canvas), so nothing else has to be installed with this one.

## What they want from it

Read the request as one of these, or a mix; say it back in a line and go on.

| They say | It is | Kept from the reference |
|---|---|---|
| 做个同款, 照着做, 讲我的… | the same video, their content | its beats (when each lands, what each does), framing, camera, type, colour, motion |
| 换成我的产品, 带货 | the same ad for their product | the same, with their product wherever the reference's appears |
| 一模一样, 复刻 (theirs to use) | a copy, frame for frame, made again so every part can change | all of it |
| 只学节奏/卡点/字幕/调色/运镜 | only those, on their material | only those |
| 节奏照 a，配色照 b | each part from its own reference | each its part |
| 横屏, 20 秒, 英文版 | another shape, length or language | all that still fits; time anchored or scaled; words translated |
| 把人换成我 (a photo) | the same, with their person | all but who |
| 多做几条, 换几个产品/钩子 | many versions of one recipe | the recipe; each version's slots changed |
| 把我这条的年份/文案换掉 | a change to their own film | everything but the change |
| 为什么好看, 拉片, 拆给我听 | a breakdown, no film | none |
| 照上次那个 | a kept recipe | what it says |

## First, what they already have

Before asking anything, look at what is here: `assets/` and `references/`, a README or brand files, their Library
(`npx openfilm media get my-media`). Their product photos, screenshots, logo, colours, fonts, footage and voice are the
content. A reference given as a link is downloaded with a tool on this computer when they agree to it (yt-dlp);
otherwise ask for the file.

## Read the reference

1. **Measure it.** `node <this skill's folder>/scripts/measure.mjs study <video>` gives:
   - every cut to the frame;
   - each shot's camera (still, pushed, panned, hand-held) and whether things move in it; a picture moving inside a
     frame that holds still (a screenshot pushed in between a template's title and captions) is measured inside it;
   - how each shot was made, by its pixels: drawn or photographic, and whether frames repeat as in generated video;
   - the text on screen and the sound: loudness, voice, music, beat, hits;
   - `storyboard.jpg`, every shot's frame with its number, start, length and how it was made, and each shot's first and
     middle frames in `shots/`.
2. **Look at it.** `… sheet <video> [a-b]` puts its frames on one picture with their times (`--every 0.1` or `--all` for
   a stretch frame by frame). `… captions <video>` writes its caption track (`captions.vtt`: every line's time, place,
   size, colours, entrance) and pictures of every line: read the words from them once and fill in the cues.
3. **Hear it.** `npx openfilm media get asr --src <video>` (or any transcriber here) times its words; `study`, `sheet` and
   `captions` then show them. A voice's tone and music's mood you cannot hear: say so where it matters.
4. **Understand it,** in a few lines the person can read:
   - why it works;
   - the hook in its first seconds;
   - its beats: each one's time and what the viewer gets there, in plain words;
   - the systems that run across cuts: captions, a title bar, a motion language, a palette, a music bed;
   - how each shot is made again, with the evidence: a page (text, UI, charts, motion graphics, 3D drawn in code),
     their footage (filmed, or a screen recording), their photo moved by the measured camera, or a generated clip.

## Plan: the same moments, their content

Write the plan as one table: each beat's time, what it does for the viewer, what carries over (timing, framing, motion,
style), and what it becomes for them.
- Every cell that names the reference's own product, story, people, jokes or words becomes theirs. Their subject
  appears everywhere the reference's did: prop, screen, demonstration, claim, and the ending that says where to find
  them.
- Claims about their product (specs, prices, results) come from them or their material, never made up; write around a
  gap.
- The opening still hooks, now for their subject, within the first three seconds.
- **Time.**
  - Where a voice drives it: write their script, make the voice first, and put each event on its words.
  - Where music or picture drives it: keep the reference's seconds and hits; cuts land on the whole millisecond
    `study` gives.
  - Narration fits about 4–5 Chinese characters or 2–3 English words a second; cut words, not pace.
  - For another length, take a stretch of the reference at its own pace when only some of it is learned; scale the
    whole (`--fit`) only when all of it must stay.
- **Look.** As dense, as well typed (the same kind of face), as layered and as clear as the reference. The reference's
  brand (its logo, its product's colours, a mark of its own) is its content: their brand takes its place, from what
  they give, or else colours that fit their subject (its name, what it is), said in the plan. The rest of the look
  stays: light, backgrounds, type, sizes, motion. Where the reference is filmed or photoreal, the remake is filmed or
  generated, never a drawing standing in. When the budget says no, say what that costs the film.

Show them, once and short: what the reference is and why it works (two or three lines), the table, what makes each
shot and what it costs, the total. Ask everything you need in that one message. Paid work waits for their yes; then
work through to the finished film.

## Make it, in layers

- **On top, as pages (exact and editable):** text, captions (OpenFilm's caption track, styled as the reference's),
  titles, logos, UI, charts, motion graphics, stickers, picture-in-picture frames.
- **Underneath, in this order:**
  1. their own footage;
  2. their photos given the reference's camera: `… motion <video> a-b` measures a shot's camera as keyframes, and
     `--box x,y,w,h` measures a part of the frame that moves on its own;
  3. generated.
- **Generating:**
  - Their physical product is never generated: use their photos, or a clip made from their photo, with its logo as a
    page above when it must read.
  - Shots of one scene go in one request. Each person and product gets the same reference picture in every request.
  - A reference clip goes to a model without the reference's text. Crop the text off and make the clip at that shape,
    or, where the text sits over a still part of the picture, cover it with that part from a moment without text. A
    blur or smear is drawn back in.
  - A person speaking: the voice first (their recording, or a voice chosen for them), then the picture made from it,
    lips with the words. A real face needs a model that takes one (Wan 3.0 does, Seedance does not).
  - Dance and action: the reference clip drives the motion, when they may use it.
  - A clip holding several shots is cut back where its own cuts are (`study` it).
  - Each request at the lowest size that serves, with its price said first.
- **Order:**
  1. A rough cut of the whole on the reference's time, with the reference's own clips as placeholders. It is a private
     preview, so they see the structure at once; none of it stays.
  2. The hardest shot that stands for the rest, made and checked.
  3. The rest, each placeholder replaced.
- **Sound:**
  - A voice where the reference has one: theirs, one chosen for them, or the words as captions when they want none.
  - Music at the reference's tempo, its hits on the reference's (OpenFilm's library first).
  - Effects on its hits. Text and stickers are never generated into a picture.
- Anything random is seeded, so every render is the same.

## Check

Render, then look at the reference and the film side by side at the opening and at the three moments that define it;
fix what is clearly wrong in one pass. Then answer three questions:
- **Theirs:** does every beat now do its work for their subject, with nothing of the reference's own content left?
- **Look:** is it as visible, dense and well typed as the reference?
- **Time:** do the moments that matter land?

`… compare <reference> <render>` measures what was asked:
- cuts, changes and hits with their offsets, and the rhythm;
- each shot's look and camera, the text on screen and the sound;
- anything of the reference left inside, and `side.mp4`.

Its options: `--only` for only some, `--fit` or `--map` when the length or words differ, `--part` for a stretch,
`--allow` for what of the reference they may use. Numbers diagnose; the eye and the request decide.

## Many versions, other languages

- Keep `references/<name>/recipe.md`: the beats, what each does and when it lands, the systems and styles, the sound,
  each shot's route and cost. "照上次那个" and every version start from it.
- For many versions (products, hooks, languages), make one project per version from the recipe, change its slots, and
  check each.
- For another language, translate the captions and on-screen words with the person or in their words, make the voice in
  that language, re-anchor the events to it, and keep everything else.
- For a change to their own film, keep the film as the base, cover only what changes with a clean patch, and set the
  new words or logo above it as pages that follow the original's timing.

## Only a breakdown

Write it as a report they can read and keep, in their language: `references/<name>/breakdown.md`, its pictures beside
it (`study` makes them). It runs in the order a remake is made: what the numbers say, what is seen, when things happen,
shot by shot, how each part is made again, the recipe. In the chat, say its first lines and where it is. Every number
comes from `study`, `captions` and the transcript; what is inferred says so and why.

1. **What it is and why it works:** one line on what it is; two or three on why it works, each resting on something
   measured (a cut speed, a hit, a word on a beat, a change in loudness). Then the numbers: length, shape, shots
   (count, average, shortest, longest), cuts a second across its length, loudness, where the voice and the music are,
   the tempo.
2. **The storyboard:** `storyboard.jpg`, every shot with its number and time.
3. **The timing:** its beats in one table: time, shots, what the viewer gets there in plain words, and what carries it
   (a cut on the beat, a word, a hit, text coming in). Then the moments that make it, its first seconds first, each
   with its time and a frame.
4. **Shot by shot:** one row a shot: #, its picture (`shots/NN.jpg`), time and length, what is in it, the camera
   (measured), the text on screen, the sound there. Under the table, each shot's strip (`shots/NN-strip.jpg`) with what
   changes across it.
5. **How each part is made again, in OpenFilm:** the pages (each kind of text: captions, titles, labels, stickers, with
   face, size, colours, place and entrance, and every caption line with its time from `captions.vtt`; the UI, charts
   and motion graphics); footage to film (framing, camera, light); photos moved by the measured camera; generated
   shots, one group a scene, with the people, places and props each needs and the request to send; the sound (the
   voice and its pace, the music's tempo and where it changes, the effects on which hits, the loudness). Each part with
   the evidence for its route.
6. **The recipe:** what to keep, what to change, what to prepare, the steps in order, and 「想做同款，这样说：」, a
   request they can copy, filled in for this video. It is also `recipe.md`, beside the report.
7. **What could not be measured:** what could not be seen or heard, and how sure each route is.

## Their content, and no one else's

- The reference's footage, music, voice and people are used, in the film or in a service, only when the person says
  they may.
- Even then a copy is made again: the reference's pictures stand in only for what was filmed, never for what can be
  drawn.
- A person made up for the film passes for no real one, not even the reference's people.
- When they will post it, say which parts are someone else's.

## When done

Tell them briefly, in their words:
- what was kept and what changed;
- what it cost;
- what could not be matched, and why;
- `side.mp4` and the recipe.
