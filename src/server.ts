import "dotenv/config";
import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createApi } from "./http-api.js";

const root = process.cwd();
const port = Number(process.env.PORT ?? 5173);
const isProduction = process.env.NODE_ENV === "production";
const app = createApi();

if (isProduction) {
  const clientDir = resolve(root, "dist/client");
  app.use(express.static(clientDir));
  app.use((request, response, next) => {
    if (request.method !== "GET") return next();
    const indexPath = resolve(clientDir, "index.html");
    if (!existsSync(indexPath)) {
      response.status(404).send("Dashboard build not found. Run npm run app:build first.");
      return;
    }
    response.sendFile(indexPath);
  });
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root,
    appType: "spa",
    server: {
      middlewareMode: true,
      fs: { deny: ["**/.env", "**/.env.*", "**/*.{crt,pem}", "**/.git/**", "**/data/**", "**/*.{yaml,yml}"] }
    }
  });
  app.use(vite.middlewares);
}

const host = isProduction ? "0.0.0.0" : "127.0.0.1";
app.listen(port, host, () => {
  console.log("Dashboard running at http://" + host + ":" + port);
});
