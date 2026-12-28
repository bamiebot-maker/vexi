import * as dotenv from "dotenv";
import { VexiStore } from "./db";
import { ZamaBscRelayer } from "./zamaRelayer";
import { VexiVaultService } from "./vaultService";
import { createVexiApp } from "./app";

dotenv.config();

const port = Number(process.env.PORT || 4300);
const host = process.env.HOST || "0.0.0.0";
const store = new VexiStore();
const relayer = new ZamaBscRelayer();
const service = new VexiVaultService(store, relayer);
const app = createVexiApp({ store, service });

app.listen(port, host, () => {
  console.log(`Vexi backend listening on http://${host}:${port}`);
});
