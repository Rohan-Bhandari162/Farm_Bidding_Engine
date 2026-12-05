import { Pool } from "pg";
import dotenv from "dotenv";

dotenv.config();

// A single shared pool is used by every route and service.
const pool = new Pool({
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  host: process.env.DB_HOST,
  port: Number.parseInt(process.env.DB_PORT || "5432", 10),
  database: process.env.DB_NAME,
});

pool.on("connect", () => {
  console.log("Connected to PostgreSQL database");
});

pool.on("error", (error) => {
  // An idle-client error should be logged; terminating the process here can
  // cause avoidable downtime. Requests using the failed client will reject.
  console.error("Unexpected PostgreSQL pool error:", error);
});

export default pool;
