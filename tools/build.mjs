// Bundles everything into one HTML file that opens with a double-click.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/app.ts"], bundle: true, write: false, minify: true, format: "iife", target: "es2022", charset: "utf8", loader: { ".txt": "text" },
});
const script = bundle.outputFiles[0].text.replaceAll("</script", "<\\/script");
const [html, css] = await Promise.all([readFile("src/index.html", "utf8"), readFile("src/style.css", "utf8")]);
await mkdir("dist", { recursive: true });
await writeFile("dist/atc-desk.html", html.replace("/*CSS*/", () => css).replace("/*JS*/", () => script));
console.log("Built dist/atc-desk.html");
