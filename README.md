# RIZE AI Studio — starter full-stack project

## Requirements
- Node.js 20 or newer
- A fal.ai account and API key
- A fal.ai video model ID

## Setup
1. Copy your existing `index.html` into this project's `public/index.html`.
2. Rename `.env.example` to `.env`.
3. Add your fal.ai API key to `FAL_KEY`.
4. Set `FAL_MODEL_ID` to a video model endpoint that your fal.ai account can use.
5. Check that the model's input schema matches `FAL_DURATION_FIELD` and `FAL_IMAGE_FIELD`.
6. Set long random values for `JWT_SECRET` and `ADMIN_SECRET`.
7. Run:

   ```bash
   npm install
   npm start
   ```

8. Open `http://localhost:3000`.

## API routes
- `POST /api/auth/register` — creates account with 30 credits
- `POST /api/auth/login`
- `GET /api/me`
- `POST /api/videos` — authenticated; multipart form fields: prompt, mode, duration, image (for image mode)
- `GET /api/videos/:id` — authenticated status/result
- `POST /api/admin/credits` — authenticated and requires `x-admin-secret`, JSON `{ "email":"user@example.com", "amount":50 }`

## Credits and billing
The app deducts 15 credits for 5 seconds and 30 credits for 10 seconds, then refunds credits if the fal request fails. These are **your app's internal credits**; they are not the same as fal.ai charges. fal.ai may bill the API account separately for model usage. Add payment, abuse prevention, rate limiting, backups, and stronger admin/user management before public launch.

## Important model compatibility note
Video model inputs differ. This server sends `prompt`, a configurable duration field (default `duration`), and for photo mode a configurable image field (default `image_url`). Read the selected model's fal.ai API schema and set the environment variable names to match it. The server keeps the fal key private; never put it in `index.html` or browser JavaScript.

## Deployment
Deploy to a Node.js host with persistent disk storage for `rize.sqlite`, Node 20+, and environment variables configured. If the host has ephemeral storage, replace SQLite with a managed database before relying on user accounts or credits.


## Deploy from Android with Render (GitHub required)
1. Create/sign in to GitHub and create a new private repository named `rize-ai`.
2. Upload all files/folders in this project to the repository root. Include `Dockerfile`, `render.yaml`, `server.js`, `package.json`, and `public/index.html`. Do NOT upload `.env` or API keys.
3. In Render, choose **New → Blueprint**, connect the GitHub repository, and deploy the `render.yaml` blueprint.
4. In the Render service's Environment settings, add `FAL_KEY` and `FAL_MODEL_ID` using the values from your fal.ai account and selected model's documentation.
5. Wait for deploy to finish, then open the `onrender.com` URL.
6. Test account registration and video generation.

The Blueprint uses a paid Starter web service and a persistent disk because SQLite needs persistent storage. Check current Render pricing before deploying. If you choose a free/ephemeral service, user accounts and credits stored in SQLite may be lost on restart/redeploy.

## Before public launch
The supplied frontend calls `/api/videos`; the backend uses fal.ai Queue. Confirm the chosen model's exact input field names and output format. Set `FAL_DURATION_FIELD` and `FAL_IMAGE_FIELD` accordingly. Never commit `.env`, FAL keys, or admin secrets to GitHub.
