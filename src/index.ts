import express, { Request, Response } from "express";
import cors from "cors";
import dotenv from "dotenv";
import { createServer } from "http";
import { Server } from "socket.io";
import pool from "./config/db";
import authRouter from "./routes/auth";
import { createMarketplaceRouter } from "./routes/marketplace";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const httpServer = createServer(app);

const io = new Server(httpServer, {
  cors: { origin: "*" },
});

app.use(cors());
app.use(express.json());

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

httpServer.listen(PORT, () => {
  console.log(`Bidding server & WebSockets running on http://localhost:${PORT}`);
});
