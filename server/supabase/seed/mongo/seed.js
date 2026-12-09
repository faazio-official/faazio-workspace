// Faazio Mongo seed — generated. Creates the user_events TTL index and the defence-in-depth
// validators. Screen layouts are Postgres-only (admins.sdui_layout_versions), not seeded here.
db = db.getSiblingDB(process.env.MONGO_DATABASE || "faazio");
db.user_events.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "user_events_ttl" });
// Reject junk at write time (the gateway handler already allowlists); keeps Atlas M0 bounded.
db.runCommand({
  collMod: "user_events",
  validator: { $jsonSchema: {
    bsonType: "object",
    required: ["userIdHash", "productId", "event", "at", "expiresAt"],
    properties: {
      userIdHash: { bsonType: "string" },
      productId: { bsonType: "string", maxLength: 64 },
      event: { enum: ["view", "cart_add", "order", "search"] },
      at: { bsonType: "date" },
      expiresAt: { bsonType: "date" }
    }
  } },
  validationLevel: "moderate",
  validationAction: "error"
});
// recommendations + product_stats are written by the Future Prod batch job; empty on the MVP.
// Validators are created lazily via collMod so the read path never has to create the collection.
for (const def of [
  { name: "recommendations", schema: {
    bsonType: "object",
    required: ["userIdHash", "productIds", "generatedAt"],
    properties: {
      userIdHash: { bsonType: "string" },
      productIds: { bsonType: "array", maxItems: 100, items: { bsonType: "string", maxLength: 64 } },
      generatedAt: { bsonType: "date" }
    } } },
  { name: "product_stats", schema: {
    bsonType: "object",
    required: ["productId", "score", "updatedAt"],
    properties: {
      productId: { bsonType: "string", maxLength: 64 },
      score: { bsonType: "double" },
      views: { bsonType: "long" },
      cartAdds: { bsonType: "long" },
      orders: { bsonType: "long" },
      updatedAt: { bsonType: "date" }
    } } },
]) {
  if (!db.getCollectionNames().includes(def.name)) db.createCollection(def.name);
  db.runCommand({ collMod: def.name, validator: { $jsonSchema: def.schema },
    validationLevel: "moderate", validationAction: "error" });
}
print("mongo seed: 3 collections (user_events, recommendations, product_stats)");
