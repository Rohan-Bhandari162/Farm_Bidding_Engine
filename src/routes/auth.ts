import { Router, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../config/db";
import { authenticateToken } from "../middleware/auth";
import { formatValidationError, loginSchema, registerSchema } from "../validation/schemas";

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Please try again later." },
});

router.post("/users", authLimiter, async (req: Request, res: Response) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error.issues) });
    return;
  }

  const { name, role, password } = parsed.data;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await pool.query(
      "INSERT INTO users (name, role, password) VALUES($1, $2, $3) RETURNING id, name, role",
      [name, role, hashedPassword],
    );

    res.status(201).json({ message: "User created successfully", user: newUser.rows[0] });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "An account with these details already exists." });
      return;
    }
    console.error("Create user error:", error);
    res.status(500).json({ error: "Internal Server Error while creating user" });
  }
});

router.post("/login", authLimiter, async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error.issues) });
    return;
  }

  const { name, password } = parsed.data;
  try {
    const userResult = await pool.query(
      "SELECT id, name, role, password FROM users WHERE name = $1",
      [name],
    );

    if (userResult.rowCount === 0) {
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }

    const user = userResult.rows[0];
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      res.status(500).json({ error: "Server authentication is not configured." });
      return;
    }

    const token = jwt.sign({ id: user.id, role: user.role }, secret, { expiresIn: "2h" });
    res.status(200).json({
      message: "Login successful!",
      token,
      user: { id: user.id, name: user.name, role: user.role },
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Internal Server Error during login" });
  }
});

router.get("/me", authenticateToken, async (req: Request, res: Response) => {
  try {
    const userResult = await pool.query(
      "SELECT id, name, role FROM users WHERE id = $1",
      [req.user!.id],
    );
    if (userResult.rowCount === 0) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ user: userResult.rows[0] });
  } catch (error) {
    console.error("Fetch profile error:", error);
    res.status(500).json({ error: "Failed to fetch user profile" });
  }
});

export default router;
