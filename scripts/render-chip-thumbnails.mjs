import { createServer } from "vite";
import { chromium } from "@playwright/test";
import { writeFile } from "node:fs/promises";
const values =
  process.argv.length > 2
    ? process.argv.slice(2).map(Number)
    : [100, 500, 2500, 10000, 50000, 100000, 1000000];
const server = await createServer({
  configFile: false,
  appType: "custom",
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
server.middlewares.use((req, res, next) => {
  if (req.url === "/__thumbs.html") {
    res.setHeader("content-type", "text/html");
    res.end('<!doctype html><base href="/">');
  } else next();
});
let browser;
try {
  await server.listen();
  const port = server.httpServer.address().port;
  browser = await chromium.launch({
    headless: true,
    args: [
      process.platform === "darwin"
        ? "--use-angle=metal"
        : "--use-angle=swiftshader",
      "--enable-webgl",
    ],
  });
  const page = await browser.newPage();
  await page.goto(`http://localhost:${port}/__thumbs.html`);
  const images = await page.evaluate(async (values) => {
    const { renderChipThumbnails } = await import("/src/chip-rendering.js");
    return renderChipThumbnails(values, { size: 192 });
  }, values);
  for (const [value, data] of Object.entries(images))
    await writeFile(
      `public/assets/chip-${value}.png`,
      Buffer.from(data.split(",")[1], "base64"),
    );
  console.log(
    `Rendered ${values.length} chip thumbnails from active chip-logo.glb.`,
  );
} finally {
  await browser?.close();
  await server.close();
}
