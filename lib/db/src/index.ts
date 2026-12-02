import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Keep idle connections alive and retire them before the database server does.
  keepAlive: true,
  idleTimeoutMillis: 30_000,
  max: 10,
});

// The database server sometimes closes an idle connection (for example during
// its own maintenance). Without a listener, Node treats that as an uncaught
// error and the whole server exits. The pool simply opens a new connection
// the next time one is needed. Only the kind of error is logged.
pool.on("error", (error) => {
  console.error(`database pool: an idle connection was closed (${error.name})`);
});
export const db = drizzle(pool, { schema });

export * from "./schema";
