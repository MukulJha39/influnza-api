import { Router } from 'express';
import env from '../../config/env';
import { LOGO_DATA_URI } from './logo';

/** Plain HTML with no scripts or external files, so it works under the API's strict CSP. */
const HOME_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Influnza API</title>
<link rel="icon" href="${LOGO_DATA_URI}">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#1b1446;color:#fff;text-align:center;font:17px/1.55 'Plus Jakarta Sans','Segoe UI',system-ui,sans-serif}
img{width:76px;height:76px;padding:10px;border-radius:20px;background:#fff}
h1{margin:24px 0 0;font-size:clamp(32px,6vw,44px);line-height:1.15;letter-spacing:-.02em}
p{margin:10px 0 0;color:#cdc5f0}
a{display:inline-block;margin-top:28px;padding:12px 24px;border-radius:999px;background:#fff;color:#6224cc;font-size:15px;font-weight:700;text-decoration:none}
a:hover{background:#ede6ff}
a:focus-visible{outline:3px solid #a57cfb;outline-offset:3px}
</style>
</head>
<body>
<main>
<img src="${LOGO_DATA_URI}" alt="">
<h1>Influnza API</h1>
<p>The API is up and running.</p>
<a href="${encodeURI(env.websiteUrl)}">Visit the website</a>
</main>
</body>
</html>`;

const router = Router();

router.get('/', (_req, res) => {
  res.type('html').send(HOME_PAGE);
});

export default router;
