import { Router } from "express";
import healthRoutes from "./health.routes.js";
import authRoutes from "../modules/auth/auth.routes.js";
import userRoutes from "../modules/users/users.routes.js";
import transitRoutes from "../modules/transit/transit.routes.js";
import notificationRoutes from "../modules/notifications/notifications.routes.js";

const router = Router();

router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/transit", transitRoutes);
router.use("/notifications", notificationRoutes);

export default router;
