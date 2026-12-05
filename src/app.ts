import express, { Request, Response } from "express";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";
import { createServer, Server as HttpServer } from "http";
import { Server } from "socket.io";
import pool from "./config/db";
import authRouter from "./routes/auth";
import { createMarketplaceRouter } from "./routes/marketplace";

dotenv.config();

export interface Application {
  app: express.Express;
  httpServer: HttpServer;
  io: Server;
}

export function createApplication(): Application {
  const app = express();
  const httpServer = createServer(app);
  const allowedOrigins = (
    process.env.CORS_ORIGIN ||
    "http://localhost:5173,http://localhost:4173"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const corsOptions: cors.CorsOptions = {
    origin(origin, callback) {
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

  app.use((
    error: unknown,
    _req: Request,
    res: Response,
    _next: express.NextFunction,
  ) => {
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

  return { app, httpServer, io };
}
