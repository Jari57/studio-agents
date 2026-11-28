# StudioAgentsAI quick start

Install Node.js 22.12 or later, then install the locked dependencies from the repository root.

```sh
npm run install:all
```

Copy `backend/.env.example` to `backend/.env` and add the credentials for the features you need. Use `frontend/.env.example` for frontend environment settings.

Start the backend and frontend in separate terminals from the repository root.

```sh
npm run backend
npm run dev
```

The frontend opens at http://localhost:5173 and the backend listens at http://localhost:3001. Use the URL printed by Vite if it selects a different frontend port.

If a port is already in use, stop the server that owns it with Ctrl+C in its terminal. To verify a change locally, run the backend tests and build both packages.

```sh
npm --prefix backend test
npm --prefix backend run build
npm run build
```
