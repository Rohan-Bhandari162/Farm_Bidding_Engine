import dotenv from "dotenv";
import pool from "./config/db";
import { createApplication } from "./app";

dotenv.config();

const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const { httpServer, io } = createApplication();

httpServer.listen(PORT, () => {
  console.log(`Bidding server & WebSockets running on http://localhost:${PORT}`);
});

let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received. Closing server gracefully...`);

  io.close(() => {
    pool.end().finally(() => process.exit(0));
  });
};

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
