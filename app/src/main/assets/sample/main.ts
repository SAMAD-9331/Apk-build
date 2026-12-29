// .ts sample - agar ye page par render ho jaye to TypeScript transpile kaam kar raha hai.

interface BuildInfo {
  runtime: string;
  transpiled: boolean;
  files: string[];
}

type BadgeKind = "ok" | "wait";

enum Target {
  Browser = "browser",
  Device = "device",
}

class Reporter {
  private items: BuildInfo[] = [];

  add(info: BuildInfo): this {
    this.items.push(info);
    return this;
  }

  first<T>(pick: (i: BuildInfo) => T): T | undefined {
    return this.items.length ? pick(this.items[0]) : undefined;
  }
}

const badge = (kind: BadgeKind, text: string): string =>
  `<span class="badge ${kind}">${text}</span>`;

const info: BuildInfo = {
  runtime: Target.Browser,
  transpiled: true,
  files: ["index.html", "style.css", "main.ts", "hello.tsx"],
};

const reporter = new Reporter().add(info);

const mount = document.getElementById("ts-mount");
const status = document.getElementById("ts-status");

if (status) {
  status.innerHTML =
    badge("ok", "TypeScript compiled") +
    " &mdash; target: <code>" + info.runtime + "</code>";
}

if (mount) {
  const rows = info.files
    .map((f) => `<div class="row"><span class="name">/${f}</span><span class="muted">served</span></div>`)
    .join("");

  mount.innerHTML = `
    <div class="card" style="margin:0;background:#0e1728">
      <p class="muted">Ye HTML ek <code>.ts</code> file ne banaya hai.</p>
      ${rows}
    </div>`;
}

const clock = document.getElementById("clock");
const tick = (): void => {
  if (clock) {
    clock.textContent = new Date().toLocaleTimeString();
  }
};
tick();
setInterval(tick, 1000);

console.log("main.ts executed. reporter items:", reporter.first<string>(i => i.runtime));
