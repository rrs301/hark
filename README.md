# Hark

Voice control for the Mac. Press Option+Space and say what you want. Claude plans it, and Hark opens apps, clicks and types for you. Ask a question and it answers aloud.

| Listening | Working through a plan | Answering |
|---|---|---|
| ![Live speech to text in the bubble](screenshots/hark-bubble-listening.png) | ![A plan with its steps ticked off](screenshots/hark-bubble-plan.png) | ![A spoken answer shown as text](screenshots/hark-bubble-answer.png) |

## Run it

You need a Mac with Apple silicon, macOS 26 or later, Xcode, Node.js, and an Anthropic API key. Gemini and Cartesia keys are optional.

```sh
cd desktop
npm install
npm run dist
```

Open the `.dmg` in `desktop/release/` and drag Hark to Applications. Then follow the Setup page in Hark Settings.

## What is here

- `desktop/`: the Mac app (Electron, TypeScript and Swift). Its [README](desktop/README.md) explains how it works, what it sends where, and its safety rules.
- `landing/`: the website, a static page.
- `screenshots/`: pictures of the app with sample data.

Hark controls your Mac, so watch what it does. It can make mistakes.

Inspired by Skydive. Not affiliated with OpenAI.
