# Farm Bidding Engine

A real-time wholesale produce marketplace connecting farmers directly with restaurants. Farmers publish produce auctions; restaurants place competing bids; connected clients receive marketplace updates through Socket.IO.

## Features

- Farmer and restaurant registration and login
- JWT-based authentication and role checks
- Farmer auction creation and deletion
- Restaurant bidding with PostgreSQL row-level locking
- Real-time auction, bid, and deletion events
- PostgreSQL connection pooling
- Request validation, authentication rate limiting, Helmet security headers, and configurable CORS

## Tech stack

| Area | Technology |
| --- | --- |
| Backend | Node.js, TypeScript, Express 5 |
| Database | PostgreSQL, `pg` |
| Authentication | JWT, bcrypt |
| Validation | Zod |
| Real-time | Socket.IO |
| Frontend | React 19, TypeScript, Vite |
| CI | GitHub Actions |

## Repository structure

```text
.
├── .github/workflows/ci.yml
├── frontend/
│   └── src/
│       └── App.tsx
├── src/
│   ├── config/db.ts
│   ├── middleware/auth.ts
│   ├── routes/
│   │   ├── auth.ts
│   │   └── marketplace.ts
│   ├── validation/schemas.ts
│   └── index.ts
├── package.json
├── package-lock.json
└── tsconfig.json
```

## Requirements

- Node.js 22 recommended
- npm
- PostgreSQL 14 or later

## Local setup

### 1. Configure the backend

Create a root `.env` file:

```env
PORT=3000
DB_USER=postgres
DB_PASSWORD=your_postgres_password
DB_HOST=localhost
DB_PORT=5432
DB_NAME=bidding_engine
JWT_SECRET=replace_with_a_long_random_secret
CORS_ORIGIN=http://localhost:5173
```

Do not commit `.env` or share your database password or JWT secret.

Create the database, then apply the versioned schema migration from the repository root:\n\n```bash\nnpm run migrate\n```\n\nThe migration creates `users`, `auctions`, `bids`, their foreign keys/check constraints, and indexes. It is tracked in `schema_migrations` and is safe to run again after it has been applied.

### 2. Install dependencies

From the repository root:

```bash
npm ci
npm --prefix frontend install
```

### 3. Configure and run the frontend

Create `frontend/.env` if the backend is not running at the default URL:

```env
VITE_API_URL=http://localhost:3000
```

Start the backend in one terminal:

```bash
npm run dev
```

Start the frontend in another terminal:

```bash
npm --prefix frontend run dev
```

The frontend defaults to `http://localhost:3000` when `VITE_API_URL` is not set. For a deployed frontend, set `VITE_API_URL` to the public backend URL and set backend `CORS_ORIGIN` to the exact frontend origin (comma-separated if more than one).

## Backend scripts

```bash
npm run dev        # Run the TypeScript backend with reload
npm run typecheck  # Check TypeScript without emitting files
npm run build      # Compile backend into dist/\nnpm run migrate    # Apply pending PostgreSQL migrations\nnpm run test:integration # Run DB-backed API and Socket.IO integration tests
```

Frontend scripts:

```bash
npm --prefix frontend run dev
npm --prefix frontend run build
npm --prefix frontend run lint
```

## API reference

All routes are prefixed with `/api`.

### Authentication

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/users` | Register with `name`, `role`, and `password` |
| POST | `/login` | Authenticate with `name` and `password`; returns a JWT |
| GET | `/me` | Return the authenticated user's profile |

Roles are `FARMER` and `RESTAURANT`. Protected routes expect:

```http
Authorization: Bearer <token>
```

### Marketplace

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/auctions` | List auctions with farmer and highest-bidder information |
| POST | `/auctions` | Create an auction (farmer only) |
| DELETE | `/auctions/:id` | Delete an auction owned by the authenticated farmer |
| POST | `/bids` | Place a bid (restaurant only) |
| GET | `/bids/highest` | Return the highest bid across the marketplace |
| GET | `/health` | Check API and database connectivity |

Auction creation expects `item_name`, `quantity`, `starting_price`, and a future ISO 8601 `end_time`. Bid placement expects a positive integer `auction_id` and positive `bid_amount`. The server validates these inputs; database constraints should also be used as a final integrity boundary.

### Socket.IO events

| Event | Payload purpose |
| --- | --- |
| `auction_created` | Includes the newly created auction |
| `market_update` | Includes auction ID, new bid, winning restaurant, and produce name |
| `auction_deleted` | Includes the deleted auction ID |

## Auction concurrency

Bid placement runs inside a PostgreSQL transaction and locks the target auction row using `SELECT ... FOR UPDATE`. This serializes competing bids for the same auction so each bid is checked against the latest committed highest bid. The auction's current-highest-bid field and bid ledger row are written in the same transaction.

## Security and configuration notes

- Keep `JWT_SECRET` private and use a long, random value in deployed environments.
- Set `CORS_ORIGIN` to the exact trusted frontend origin(s); the development default permits localhost Vite origins.
- Authentication endpoints are rate-limited.
- Request bodies are size-limited and Helmet sets common security headers.
- Use HTTPS in production.
- Back up PostgreSQL and apply schema changes through reviewed migrations before production deployments.

## Validation status

The backend CI workflow starts an isolated PostgreSQL service, runs migrations, and executes integration tests for registration/login, profile lookup, auction creation/deletion, role restrictions, bid validation, concurrent bids, and Socket.IO events. It then runs `npm ci`, `npm run typecheck`, and `npm run build`. The frontend CI uses `npm ci`, ESLint, and a production build. Run the integration suite only against a dedicated test database: it truncates the marketplace tables.
