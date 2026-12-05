const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { once } = require("node:events");
const { io: connectSocket } = require("socket.io-client");
const { createApplication } = require("../../src/app");
const pool = require("../../src/config/db").default;
const { runMigrations } = require("../../src/scripts/migrate");

let httpServer;
let io;
let socket;
let baseUrl;

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  return { response, body };
}

function waitForSocketEvent(eventName) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for Socket.IO event: ${eventName}`));
    }, 5000);
    const onEvent = (payload) => {
      clearTimeout(timeout);
      resolve(payload);
    };
    socket.once(eventName, onEvent);
  });
}

async function registerAndLogin(name, role) {
  const registration = await request("/api/users", {
    method: "POST",
    body: JSON.stringify({ name, role, password: "test-password-123" }),
  });
  assert.equal(registration.response.status, 201, registration.body.error);

  const login = await request("/api/login", {
    method: "POST",
    body: JSON.stringify({ name, password: "test-password-123" }),
  });
  assert.equal(login.response.status, 200, login.body.error);
  return { ...login.body.user, token: login.body.token };
}

before(async () => {
  const databaseName = process.env.DB_NAME || "";
  if (!/(^test$|[_-]test$)/i.test(databaseName)) {
    throw new Error(
      "Refusing to run destructive integration tests unless DB_NAME ends in 'test'.",
    );
  }

  await runMigrations();
  await pool.query("TRUNCATE TABLE bids, auctions, users RESTART IDENTITY CASCADE");

  ({ httpServer, io } = createApplication());
  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, resolve);
  });

  const address = httpServer.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
  socket = connectSocket(baseUrl, {
    transports: ["websocket"],
    reconnection: false,
  });
  await once(socket, "connect");
});

after(async () => {
  socket?.close();
  if (io) {
    await new Promise((resolve) => io.close(resolve));
  }
  await pool.end();
});

test("auth, auction lifecycle, bidding concurrency, and Socket.IO events", async () => {
  const health = await request("/api/health");
  assert.equal(health.response.status, 200);
  assert.equal(health.body.status, "UP");

  const invalidRegistration = await request("/api/users", {
    method: "POST",
    body: JSON.stringify({
      name: "invalid-role",
      role: "ADMIN",
      password: "test-password-123",
    }),
  });
  assert.equal(invalidRegistration.response.status, 400);

  const farmer = await registerAndLogin("test-farmer", "FARMER");
  const restaurantA = await registerAndLogin("test-restaurant-a", "RESTAURANT");
  const restaurantB = await registerAndLogin("test-restaurant-b", "RESTAURANT");

  const profile = await request("/api/me", {
    headers: { Authorization: `Bearer ${farmer.token}` },
  });
  assert.equal(profile.response.status, 200);
  assert.equal(profile.body.user.id, farmer.id);

  const invalidLogin = await request("/api/login", {
    method: "POST",
    body: JSON.stringify({ name: "test-farmer", password: "wrong-password" }),
  });
  assert.equal(invalidLogin.response.status, 401);

  const auctionCreatedEvent = waitForSocketEvent("auction_created");
  const created = await request("/api/auctions", {
    method: "POST",
    headers: { Authorization: `Bearer ${farmer.token}` },
    body: JSON.stringify({
      item_name: "Test tomatoes",
      quantity: "100 kg",
      starting_price: 100,
      end_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(created.response.status, 201, created.body.error);
  const auctionId = created.body.auction.id;
  const createdEvent = await auctionCreatedEvent;
  assert.equal(createdEvent.auction.id, auctionId);

  const forbiddenAuction = await request("/api/auctions", {
    method: "POST",
    headers: { Authorization: `Bearer ${restaurantA.token}` },
    body: JSON.stringify({
      item_name: "Should be forbidden",
      quantity: "1 kg",
      starting_price: 10,
      end_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    }),
  });
  assert.equal(forbiddenAuction.response.status, 403);

  const lowBid = await request("/api/bids", {
    method: "POST",
    headers: { Authorization: `Bearer ${restaurantA.token}` },
    body: JSON.stringify({ auction_id: auctionId, bid_amount: 99 }),
  });
  assert.equal(lowBid.response.status, 400);

  const invalidPrecisionBid = await request("/api/bids", {
    method: "POST",
    headers: { Authorization: `Bearer ${restaurantA.token}` },
    body: JSON.stringify({ auction_id: auctionId, bid_amount: 99.999 }),
  });
  assert.equal(invalidPrecisionBid.response.status, 400);

  const farmerBid = await request("/api/bids", {
    method: "POST",
    headers: { Authorization: `Bearer ${farmer.token}` },
    body: JSON.stringify({ auction_id: auctionId, bid_amount: 120 }),
  });
  assert.equal(farmerBid.response.status, 403);

  const firstBidEvent = waitForSocketEvent("market_update");
  const firstBid = await request("/api/bids", {
    method: "POST",
    headers: { Authorization: `Bearer ${restaurantA.token}` },
    body: JSON.stringify({ auction_id: auctionId, bid_amount: 100 }),
  });
  assert.equal(firstBid.response.status, 201, firstBid.body.error);
  const firstEvent = await firstBidEvent;
  assert.equal(Number(firstEvent.new_bid), 100);

  const concurrentEvents = [];
  concurrentEvents.push(waitForSocketEvent("market_update"));
  const concurrentResponses = await Promise.all([
    request("/api/bids", {
      method: "POST",
      headers: { Authorization: `Bearer ${restaurantA.token}` },
      body: JSON.stringify({ auction_id: auctionId, bid_amount: 110 }),
    }),
    request("/api/bids", {
      method: "POST",
      headers: { Authorization: `Bearer ${restaurantB.token}` },
      body: JSON.stringify({ auction_id: auctionId, bid_amount: 110 }),
    }),
  ]);

  const statuses = concurrentResponses.map(({ response }) => response.status).sort();
  assert.deepEqual(statuses, [201, 400]);
  await concurrentEvents[0];

  const highest = await request("/api/bids/highest");
  assert.equal(Number(highest.body.new_bid), 110);

  const stored = await pool.query(
    "SELECT current_highest_bid FROM auctions WHERE id = $1",
    [auctionId],
  );
  assert.equal(Number(stored.rows[0].current_highest_bid), 110);

  const deleteEvent = waitForSocketEvent("auction_deleted");
  const deleted = await request(`/api/auctions/${auctionId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${farmer.token}` },
  });
  assert.equal(deleted.response.status, 200, deleted.body.error);
  const deletionPayload = await deleteEvent;
  assert.equal(Number(deletionPayload.auction_id), auctionId);

  const remainingBids = await pool.query(
    "SELECT COUNT(*)::int AS count FROM bids WHERE auction_id = $1",
    [auctionId],
  );
  assert.equal(remainingBids.rows[0].count, 0);
});
