// Run with node scripts/generate-site-icons.mjs after editing the tab icon.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const svg = await readFile(new URL("../app/icon.svg", import.meta.url), "utf8");
const render = (source, size) => sharp(Buffer.from(source), { density: 864 })
  .resize(size, size).png({ compressionLevel: 9 });

// Mobile launchers apply their own corners or masks. Keep the background
// opaque and the emblem within the central safe zone of the maskable icon.
for (const [size, scale, path] of [
  [180, 0.83, "../app/apple-icon.png"],
  [192, 0.83, "../public/assets/shinobi-192.png"],
  [512, 0.70, "../public/assets/shinobi-512.png"]
]) {
  const source = svg.replace('rx="11"', 'rx="0"')
    .replace("<g ", `<g transform="translate(24 24) scale(${scale}) translate(-24 -24)" `);
  const png = await render(source, size).removeAlpha().toBuffer();
  await writeFile(new URL(path, import.meta.url), png);
}

// ICO directory followed by one PNG frame for each common tab / bookmark size.
const sizes = [16, 32, 48];
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
const frames = [directory];
let offset = directory.length;
for (const [index, size] of sizes.entries()) {
  const png = await render(svg, size).toBuffer();
  const entry = 6 + index * 16;
  directory[entry] = directory[entry + 1] = size;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  frames.push(png);
  offset += png.length;
}
await writeFile(new URL("../app/favicon.ico", import.meta.url), Buffer.concat(frames));
