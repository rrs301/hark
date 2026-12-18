# Hark

Voice control for the Mac. Press Option+Space or click the bubble once, and talk. Hark acts at each pause and keeps listening until you press again or say "stop listening". You can add to a task or correct it while it runs. Say "stop" or press Escape to stop the task.

Ask a question, such as "any meetings in the next two days?", and Hark answers aloud. While it speaks it ignores the microphone, except for "stop". Escape, Option+Space or a click also end the answer.

## Install

1. Run `npm install`, then `npm run dist`. This needs Xcode, macOS 26 or later, and an Apple silicon Mac.
2. Open the `.dmg` in `release/` and drag Hark to Applications.
3. In Hark Settings, allow Microphone, Accessibility and Screen Recording, then reopen Hark.
4. Sign in to Claude with `ant auth login`, or save an Anthropic API key in Settings. Claude Sonnet 5.5 is the default model. Gemini and Cartesia keys are optional.

`npm run dist:public` builds the installer for a GitHub release, without your Apple signing name in it. Upload it as `Hark.dmg`.

`npm start` runs it without packaging. `npm test` runs the tests. `node test/continuous.mjs file.aiff` tries the speech recogniser on a recording.

## How it stays fast

- Speech is recognised on the Mac while you talk (`native/Listener.swift`).
- The connection and prompt cache are warmed while you are still speaking.
- Each action runs as soon as its part of Claude's reply has arrived (`src/agent.ts`).
- Claude gets an outline of the front window from macOS, so most clicks need no screenshot. Gemini finds the rest (`src/vision.ts`).

## Voice

`src/speech.ts` speaks each sentence as soon as Claude has written it. Automatic uses Cartesia (sonic-3.6), then Gemini (3.8 Flash-Lite TTS), then the Mac's own voice, depending on which keys are saved. If one fails, the next takes over. Calendar questions use a read-only tool (`native/Calendar.swift`) that sees the accounts in the Mac's Calendar app.

## Safety

- `src/policy.ts` asks before sending or deleting, unless you said it yourself ("send hi to Anna") or chose "Always" for that app. Buying, account changes and commands always ask. A setting makes it ask every time. Ordinary AppleScripts run without a question, and scripts with shell commands are first sent back to Claude to find another way. It matches words and known apps, so it can miss some cases. Watch what it does.
- Escape or "stop" stops the task. The microphone goes off when the Mac locks or sleeps. Hark never types in password fields.
- Claude's refusal fallbacks are off on purpose: a second model could repeat actions that already ran.
- An outline of the front window goes to Anthropic with each step. Screenshots go to Google, or to Anthropic without a Gemini key. Apps that name few of their buttons, such as CapCut, also send a screenshot to Anthropic at each step.
- Calendar events go to Anthropic when you ask about them. Spoken answers go to the voice service in use.
- Errors, action names and approval results go to `~/Library/Logs/Hark/hark.log`, without what you said or typed.
