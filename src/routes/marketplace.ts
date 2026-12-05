import { Router, Request, Response } from "express";
import { Server } from "socket.io";
import { PoolClient } from "pg";
import pool from "../config/db";
import { authenticateToken } from "../middleware/auth";
import {
  createAuctionSchema,
  formatValidationError,
  placeBidSchema,
} from "../validation/schemas";

class MarketplaceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "MarketplaceError";
  }
}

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
    const auctionId = Number(req.params.id);
    if (!Number.isSafeInteger(auctionId) || auctionId <= 0) {
      res.status(400).json({ error: "Auction ID must be a positive integer." });
      return;
    }

    let client: PoolClient | undefined;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;

      const check = await client.query(
        "SELECT farmer_id FROM auctions WHERE id = $1 FOR UPDATE",
        [auctionId],
      );
      if (check.rowCount === 0) {
        throw new MarketplaceError("Auction not found", 404);
      }
      if (check.rows[0].farmer_id !== req.user!.id) {
        throw new MarketplaceError(
          "Forbidden. You can only delete your own auctions.",
          403,
        );
      }

      await client.query("DELETE FROM bids WHERE auction_id = $1", [auctionId]);
      await client.query("DELETE FROM auctions WHERE id = $1", [auctionId]);
      await client.query("COMMIT");
      transactionStarted = false;

      io.emit("auction_deleted", { auction_id: auctionId });
      res.json({ message: "Auction deleted successfully" });
    } catch (error) {
      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Auction deletion rollback error:", rollbackError);
        }
      }
      if (error instanceof MarketplaceError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error("Delete auction error:", error);
      res.status(500).json({ error: "Failed to delete auction" });
    } finally {
      client?.release();
    }
  });

  router.post("/auctions", authenticateToken, async (req: Request, res: Response) => {
    const parsed = createAuctionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatValidationError(parsed.error.issues) });
      return;
    }

    try {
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

      const { item_name, quantity, starting_price, end_time } = parsed.data;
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
    const parsed = placeBidSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatValidationError(parsed.error.issues) });
      return;
    }

    const { auction_id, bid_amount } = parsed.data;
    const restaurantId = req.user!.id;
    let client: PoolClient | undefined;
    let transactionStarted = false;

    try {
      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;

      const userCheck = await client.query(
        "SELECT id, name, role FROM users WHERE id = $1",
        [restaurantId],
      );
      if (userCheck.rowCount === 0) {
        throw new MarketplaceError("Restaurant does not exist.", 404);
      }
      if (userCheck.rows[0].role !== "RESTAURANT") {
        throw new MarketplaceError("Only restaurants can bid.", 403);
      }

      const auctionRes = await client.query(
        "SELECT * FROM auctions WHERE id = $1 FOR UPDATE",
        [auction_id],
      );
      if (auctionRes.rowCount === 0) {
        throw new MarketplaceError("Auction not found.", 404);
      }

      const auction = auctionRes.rows[0];
      if (new Date(auction.end_time) <= new Date()) {
        throw new MarketplaceError("Auction has already ended.", 400);
      }
      if (auction.farmer_id === restaurantId) {
        throw new MarketplaceError("You cannot bid on your own auction.", 403);
      }

      const currentBid = Number(auction.current_highest_bid);
      const startingPrice = Number(auction.starting_price);
      if (currentBid === 0 && bid_amount < startingPrice) {
        throw new MarketplaceError(
          `Bid must be at least the starting price of ₹${startingPrice}`,
          400,
        );
      }
      if (currentBid > 0 && bid_amount <= currentBid) {
        throw new MarketplaceError(
          `Bid must be strictly higher than ₹${currentBid}`,
          400,
        );
      }

      const auctionUpdate = await client.query(
        "UPDATE auctions SET current_highest_bid = $1 WHERE id = $2 RETURNING *",
        [bid_amount, auction_id],
      );
      const newBid = await client.query(
        "INSERT INTO bids (auction_id, restaurant_id, bid_amount) VALUES ($1, $2, $3) RETURNING *",
        [auction_id, restaurantId, bid_amount],
      );
      await client.query("COMMIT");
      transactionStarted = false;

      io.emit("market_update", {
        message: "NEW HIGH BID!",
        auction_id,
        new_bid: bid_amount,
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
      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("Bid rollback error:", rollbackError);
        }
      }
      if (error instanceof MarketplaceError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error("Bid transaction error:", error);
      res.status(500).json({ error: "Failed to process bid. Please try again." });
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
