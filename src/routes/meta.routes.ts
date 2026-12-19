import { Router } from "express";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  SEVERITIES,
  SEVERITY_LABELS,
  STATUSES,
  STATUS_LABELS,
} from "../utils/categories.js";
import { wrap } from "../utils/http.js";

export const metaRouter = Router();

metaRouter.get(
  "/categories",
  wrap(async () => ({
    categories: CATEGORIES.map(key => ({ key, label: CATEGORY_LABELS[key] })),
    statuses: STATUSES.map(key => ({ key, label: STATUS_LABELS[key] })),
    severities: SEVERITIES.map(key => ({ key, label: SEVERITY_LABELS[key] })),
  })),
);
