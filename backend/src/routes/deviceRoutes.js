import { Router } from "express";
import { addDevice, removeDevice } from "../controllers/deviceController.js";

const router = Router();

router.post("/", addDevice);
router.delete("/", removeDevice);

export default router;
