import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Push notifications need Firebase, which is set up by android/app/google-services.json.
// Builds without that file leave push off (registering without Firebase crashes the app).
const pushEnabled = existsSync(fileURLToPath(new URL("./android/app/google-services.json", import.meta.url)));

export default defineConfig({
  plugins: [react()],
  define: {
    __PUSH_ENABLED__: JSON.stringify(pushEnabled),
  },
});
