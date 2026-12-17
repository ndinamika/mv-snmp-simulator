---
applyTo: "frontend/src/**"
---

# Frontend Review & Coding Guidelines (React / TypeScript / Vite)

- **Type safety**: Avoid introducing TypeScript errors (`tsc && vite build` must pass cleanly) and avoid untyped `any` where API response types can be modeled in `frontend/src/api/client.ts`.
- **API & WebSocket contracts**: Verify every endpoint path, query param, request body, and response field matches the FastAPI routes in `backend/api/`.
- **Effect & WebSocket cleanup**: Any `setInterval`, `WebSocket`, `AbortController`, or event listener registered inside `useEffect` must be properly cleaned up on unmount or dependency change to avoid memory leaks and stale state updates.
- **Error & empty states**: Handle failed API calls and disconnected WebSocket states gracefully without crashing the UI.
- **Security**: Never use `dangerouslySetInnerHTML` with unsanitized device, OID, or log strings.
