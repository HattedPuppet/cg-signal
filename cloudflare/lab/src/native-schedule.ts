export const PRIMARY_CRON = "0 21 * * *"; // 06:00 JST the following day
export const RETRY_CRON = "0 22 * * *"; // 07:00 JST the following day
export const PROBE_CRON = "* * * * *";
export const MAX_PROBE_WINDOW_MS = 25 * 60_000;
export const MAX_VALIDATOR_AGE_MS = 3 * 86_400_000;
