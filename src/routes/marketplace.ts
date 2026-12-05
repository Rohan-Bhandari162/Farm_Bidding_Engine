import { Router, Request, Response } from "express";
import { Server } from "socket.io";
import { PoolClient } from "pg";
import pool from "../config/db";
import { authenticateToken } from "../middleware/auth";

export const createMarketplaceRouter = (io: Server) => {
  const router = Router();

  router.get("/auctions", async (_req: Request, res: Response) => {
    try {
      const result = await pool.query(
        `SELECT a.*, u.name AS farmer_name,
          hb.restaurant_id AS highest_bidder_id,
          ru.name AS highest_bidder_name
        FROM auctions a
        LEFT JOIN users u ON a.farmer_id = u.id
        LEFT JOIN LATERAL (
          SELECT b.restaurant_id, b.bid_amount FROM bids b
          WHERE b.auction_id = a.id
          ORDER BY b.bid_amount DESC, b.created_at DESC LIMIT 1
        ) hb ON true
        LEFT JOIN users ru ON hb.restaurant_id = ru.id
        ORDER BY a.created_at DESC`,
      );
      res.json(result.rows);
    } catch (error) {
      console.error("Fetch auctions error:", error);
      res.status(500).json({ error: "Failed to fetch auctions" });
    }
  });

  router.delete("/auctions/:id", authenticateToken, async (req: Request, res: Response) => {
    try {
      const auctionId = req.params.id;
      const check = await pool.query("SELECT * FROM auctions WHERE id = $1", [auctionId]);
      if (check.rowCount === 0) {
        res.status(404).json({ error: "Auction not found" });
        return;
      }
      if (check.rows[0].farmer_id !== req.user!.id) {
        res.status(403).json({ error: "Forbidden. You can only delete your own auctions." });
        return;
      }

      // Keep the existing delete behavior, but make the two deletes atomic.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM bids WHERE auction_id = $1", [auctionId]);
        await client.query("DELETE FROM auctions WHERE id = $1", [auctionId]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      io.emit("auction_deleted", { auction_id: Number(auctionId) });
      res.json({ message: "Auction deleted successfully" });
    } catch (error) {
      console.error("Delete auction error:", error);
      res.status(500).json({ error: "Failed to delete auction" });
    }
  });

  router.post("/auctions", authenticateToken, async (req: Request, res: Response) => {
    try {
      const { item_name, quantity, starting_price, end_time } = req.body;
      const farmerId = req.user!.id;
      const userCheck = await pool.query(
        "SELECT id, name, role FROM users WHERE id = $1",
        [farmerId],
      );
      if (userCheck.rowCount === 0) {
        res.status(404).json({ error: "User not found in the database." });
        return;
      }
      if (userCheck.rows[0].role !== "FARMER") {
        res.status(403).json({ error: "Forbidden. Only registered farmers can create auctions." });
        return;
      }

      const newAuction = await pool.query(
        `INSERT INTO auctions (farmer_id, item_name, quantity, starting_price, end_time)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [farmerId, item_name, quantity, starting_price, end_time],
      );
      const createdAuction = { ...newAuction.rows[0], farmer_name: userCheck.rows[0].name };
      io.emit("auction_created", {
        message: "New produce auction listed!",
        auction: createdAuction,
      });
      res.status(201).json({ message: "Auction deployed successfully!", auction: createdAuction });
    } catch (error) {
      console.error("Create auction error:", error);
      res.status(500).json({ error: "Internal Server Error while creating the auction." });
    }
  });

  router.post("/bids", authenticateToken, async (req: Request, res: Response) => {
    const { auction_id, bid_amount } = req.body;
    const restaurantId = req.user!.id;
    if (!auction_id || bid_amount === undefined || bid_amount === null) {
      res.status(400).json({ error: "All fields are required." });
      return;
    }
    const amount = Number(bid_amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: "Bid amount must be positive." });
      return;
    }

    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query("BEGIN");

      const userCheck = await client.query(
        "SELECT id, name, role FROM users WHERE id = $1",
        [restaurantId],
      );
      if (userCheck.rowCount === 0) throw new Error("Restaurant does not exist.");
      if (userCheck.rows[0].role !== "RESTAURANT") throw new Error("Only restaurants can bid.");

      const auctionRes = await client.query(
        "SELECT * FROM auctions WHERE id = $1 FOR UPDATE",
        [auction_id],
      );
      if (auctionRes.rowCount === 0) throw new Error("Auction not found.");

      const auction = auctionRes.rows[0];
      if (new Date(auction.end_time) <= new Date()) throw new Error("Auction has already ended.");
      if (auction.farmer_id === restaurantId) throw new Error("You cannot bid on your own auction.");

      const currentBid = Number(auction.current_highest_bid);
      const startingPrice = Number(auction.starting_price);
      if (currentBid === 0 && amount < startingPrice) {
        throw new Error(`Bid must be at least the starting price of ₹${startingPrice}`);
      }
      if (currentBid > 0 && amount <= currentBid) {
        throw new Error(`Bid must be strictly higher than ₹${currentBid}`);
      }

      const auctionUpdate = await client.query(
        "UPDATE auctions SET current_highest_bid = $1 WHERE id = $2 RETURNING *",
        [amount, auction_id],
      );
      const newBid = await client.query(
        "INSERT INTO bids (auction_id, restaurant_id, bid_amount) VALUES ($1, $2, $3) RETURNING *",
        [auction_id, restaurantId, amount],
      );
      await client.query("COMMIT");

      io.emit("market_update", {
        message: "NEW HIGH BID!",
        auction_id,
        new_bid: amount,
        winner_id: restaurantId,
        winner_name: userCheck.rows[0].name,
        item_name: auction.item_name,
      });
      res.status(201).json({
        message: "Bid accepted successfully.",
        bid: newBid.rows[0],
        auction_status: auctionUpdate.rows[0],
      });
    } catch (error) {
      if (client) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) { console.error("Bid rollback error:", rollbackError); }
      }
      const message = error instanceof Error ? error.message : "Transaction failed.";
      console.error("Transaction error:", message);
      res.status(400).json({ error: message });
    } finally {
      client?.release();
    }
  });

  router.get("/bids/highest", async (_req: Request, res: Response) => {
    try {
      const result = await pool.query(
        "SELECT bid_amount, restaurant_id FROM bids ORDER BY bid_amount DESC LIMIT 1",
      );
      if (result.rowCount && result.rowCount > 0) {
        res.json({ new_bid: result.rows[0].bid_amount, winner_id: result.rows[0].restaurant_id });
      } else {
        res.json(null);
      }
    } catch (error) {
      console.error("Fetch highest bid error:", error);
      res.status(500).json({ error: "Failed to fetch highest bid" });
    }
  });

  return router;
};
