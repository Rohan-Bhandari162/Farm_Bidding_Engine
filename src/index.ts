import express, { Request, Response } from "express";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";
import { createServer } from "http";
import { Server } from "socket.io";
import pool from "./config/db";
import authRouter from "./routes/auth";
import { createMarketplaceRouter } from "./routes/marketplace";

dotenv.config();

const app = express();
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const httpServer = createServer(app);

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173,http://localhost:4173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    // Non-browser clients such as curl/Postman do not send an Origin header.
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error("Origin is not allowed by CORS."));
  },
};

const io = new Server(httpServer, { cors: corsOptions });

app.disable("x-powered-by");
app.use(helmet());
app.use(cors(corsOptions));
app.use(express.json({ limit: "100kb" }));

io.on("connection", (socket) => {
  console.log(`new client connected to the market: ${socket.id}`);
  socket.on("disconnect", () => {
    console.log(`Client disconnected: ${socket.id}`);
  });
});

app.get("/", (_req: Request, res: Response) => {
  res.send("Welcome to the Farm-to-Restaurant Bidding Engine API");
});

app.get("/api/health", async (_req: Request, res: Response) => {
  try {
    const dbResult = await pool.query("SELECT NOW()");
    res.status(200).json({
      status: "UP",
      database_time: dbResult.rows[0].now,
      message: "Farm Bidding Engine is running seamlessly.",
    });
  } catch (error) {
    console.error("Health check error:", error);
    res.status(500).json({ status: "DOWN", error: "Database connection failed" });
  }
});

app.use("/api", authRouter);
app.use("/api", createMarketplaceRouter(io));

// Express 5 forwards rejected async handlers, and this handler also catches
// synchronous middleware/parser errors that reach the application boundary.
app.use((error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ error: "Request body contains invalid JSON." });
    return;
  }
  if (error instanceof Error && error.message === "Origin is not allowed by CORS.") {
    res.status(403).json({ error: error.message });
    return;
  }
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = Number(error.status);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({
        error: status === 413 ? "Request body is too large." : "Invalid request.",
      });
      return;
    }
  }
  console.error("Unhandled request error:", error);
  res.status(500).json({ error: "Internal Server Error" });
});

httpServer.listen(PORT, () => {
  console.log(`Bidding server & WebSockets running on http://localhost:${PORT}`);
});

const shutdown = (signal: string) => {
  console.log(`${signal} received. Closing server gracefully...`);
  // Close Socket.IO first so active websocket connections cannot keep the
  // HTTP server open indefinitely, then release the PostgreSQL pool.
  io.close(() => {
    pool.end().finally(() => process.exit(0));
  });
};

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
