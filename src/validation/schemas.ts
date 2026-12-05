import { z } from "zod";

export const registerSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(255, "Name must be 255 characters or fewer."),
  role: z.enum(["FARMER", "RESTAURANT"], {
    error: "Role must be strictly FARMER or RESTAURANT.",
  }),
  password: z.string().min(6, "Password must be at least 6 characters long."),
});

export const loginSchema = z.object({
  name: z.string().trim().min(1, "Name is required."),
  password: z.string().min(1, "Password is required."),
});

const moneySchema = z.coerce
  .number()
  .finite()
  .positive("Amount must be positive.")
  .max(9_999_999_999.99, "Amount exceeds the supported database range.")
  .refine(
    (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-7,
    "Amount can have at most two decimal places.",
  );

export const createAuctionSchema = z.object({
  item_name: z.string().trim().min(1, "Produce name is required.").max(255, "Produce name must be 255 characters or fewer."),
  quantity: z.string().trim().min(1, "Quantity is required.").max(100, "Quantity must be 100 characters or fewer."),
  starting_price: moneySchema,
  end_time: z.string().datetime({ offset: true }).refine(
    (value) => new Date(value).getTime() > Date.now(),
    "Auction closing time must be in the future.",
  ),
});

export const placeBidSchema = z.object({
  auction_id: z.coerce.number().int().positive(),
  bid_amount: moneySchema,
});

export const formatValidationError = (issues: { message: string }[]) =>
  issues.map((issue) => issue.message).join(" ");
