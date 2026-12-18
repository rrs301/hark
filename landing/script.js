// The hero demo: words appear, then the steps tick off. Without JavaScript the page shows a still picture.
const stage = document.querySelector(".stage");
const said = document.getElementById("said");
const steps = document.getElementById("steps");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const demos = [
  { say: "Email Anna I'll see her Saturday at one.", steps: ["Open Mail", "New message to Anna", "Write the message"] },
  { say: "Any meetings in the next two days?", answer: "You have two. Standup is tomorrow at half past ten, and lunch with Anna is on Saturday at one." },
  { say: "Open Safari and find flights to Goa", steps: ["Open Safari", "Search for flights to Goa", "Show morning flights"] },
];

const mode = (name) => { stage.className = "stage " + name; };

async function play(demo) {
  steps.hidden = true;
  mode("listening");
  const words = demo.say.split(" ");
  for (let i = 1; i <= words.length; i++) {
    said.textContent = "“" + words.slice(0, i).join(" ") + (i === words.length ? "”" : "");
    await wait(190);
  }
  await wait(600);
  steps.hidden = false;
  if (demo.answer) {
    mode("speaking");
    steps.replaceChildren(Object.assign(document.createElement("li"), { className: "answer", textContent: demo.answer }));
    return wait(4200);
  }
  mode("acting");
  const items = demo.steps.map((text) => Object.assign(document.createElement("li"), { textContent: text }));
  steps.replaceChildren(...items);
  for (const item of items) {
    item.className = "now";
    await wait(1000);
    item.className = "done";
  }
  await wait(1600);
}

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  (async () => {
    for (let i = 0; ; i = (i + 1) % demos.length) await play(demos[i]);
  })();
}

const copy = document.getElementById("copy");
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(document.querySelector(".clone code").textContent);
    copy.textContent = "Copied";
  } catch {
    copy.textContent = "Press ⌘C";
    getSelection().selectAllChildren(document.querySelector(".clone code"));
  }
  setTimeout(() => { copy.textContent = "Copy"; }, 2000);
});
