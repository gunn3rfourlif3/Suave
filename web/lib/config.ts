/** The API base including its global /api prefix. */
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3100/api').replace(/\/$/, '');
