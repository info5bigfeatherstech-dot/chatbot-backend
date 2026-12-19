import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { AdminUser } from "../models/AdminUser.js";
import { ADMIN_ROLES } from "../constants/index.js";
import { logger } from "../utils/logger.js";

async function seedAdmin() {
  const email = process.env.SEED_ADMIN_EMAIL || "admin@chatbot.local";
  const password = process.env.SEED_ADMIN_PASSWORD || "ChangeMeStrongPass123!";
  const name = process.env.SEED_ADMIN_NAME || "Super Admin";

  await connectDatabase();

  const existing = await AdminUser.findOne({ email });
  if (existing) {
    logger.info({ email }, "Admin user already exists");
  } else {
    const passwordHash = await AdminUser.hashPassword(password);
    await AdminUser.create({
      email,
      name,
      role: ADMIN_ROLES.SUPER_ADMIN,
      passwordHash,
      isActive: true,
    });
    logger.info(
      { email, role: ADMIN_ROLES.SUPER_ADMIN },
      "Seeded initial admin user",
    );
  }

  await disconnectDatabase();
}

seedAdmin().catch((err) => {
  logger.error({ err: err.message }, "Failed to seed admin user");
  process.exit(1);
});
