import { maintainSession } from "./utils/api";

App({ onShow() { void maintainSession().catch(() => {}); } });
