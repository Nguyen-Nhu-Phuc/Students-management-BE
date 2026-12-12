import { httpServerHandler } from "cloudflare:node";
import { app } from "./index.js";
import { withWorkerDatabase } from "./db/mysql.js";

const port = 3000;
app.listen(port);
const handler = httpServerHandler({ port });

export default {
  fetch(request, env, ctx) {
    return withWorkerDatabase(env.TIDB_DATABASE_URL, () => handler.fetch(request, env, ctx));
  },
};
