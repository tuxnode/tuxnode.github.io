import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs";

const blocks = document.querySelectorAll(
  'pre > code[data-lang="mermaid"], pre > code.language-mermaid, code.mermaid'
);

if (blocks.length > 0) {
  for (const code of blocks) {
    const container = document.createElement("div");
    container.className = "mermaid";
    container.textContent = code.textContent;

    const pre = code.closest("pre");
    if (pre) {
      pre.replaceWith(container);
    } else {
      code.replaceWith(container);
    }
  }

  mermaid.initialize({
    startOnLoad: false,
    theme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default",
    securityLevel: "strict"
  });

  await mermaid.run({ querySelector: ".mermaid" });
}
