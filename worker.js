
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const json = (data, status = 200) =>
      Response.json(data, { status });

    const page = (message) =>
      new Response(
        `<!doctype html><html><body style="font-family:Arial;padding:30px">
        <h2>SocialPilot AI</h2><p>${message}</p></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );

    function decodeBase64Url(value) {
      const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
      return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
    }

    async function getHmacKey() {
      return crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(env.FACEBOOK_APP_SECRET),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"]
      );
    }

    async function saveRows(table, userId, rows) {
      const headers = {
        "apikey": env.SUPABASE_SECRET_KEY,
        "Authorization": `Bearer ${env.SUPABASE_SECRET_KEY}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal"
      };

      const base = `${env.SUPABASE_URL}/rest/v1/${table}`;

      const deleted = await fetch(
        `${base}?user_id=eq.${encodeURIComponent(userId)}`,
        { method: "DELETE", headers }
      );

      if (!deleted.ok) {
        throw new Error(`Could not update ${table}`);
      }

      if (rows.length) {
        const inserted = await fetch(base, {
          method: "POST",
          headers,
          body: JSON.stringify(rows)
        });

        if (!inserted.ok) {
          throw new Error(`Could not save ${table}`);
        }
      }
    }

    if (url.pathname === "/api/health") {
      return json({
        success: true,
        message: "SocialPilot AI Worker is running"
      });
    }

    // Start Facebook Login
    if (url.pathname === "/auth/facebook" && request.method === "POST") {
      try {
        const auth = request.headers.get("Authorization");

        if (!auth?.startsWith("Bearer ")) {
          return json({ error: "Please login first" }, 401);
        }

        const sessionToken = auth.slice(7);

        const userResponse = await fetch(
          `${env.SUPABASE_URL}/auth/v1/user`,
          {
            headers: {
              "apikey": env.SUPABASE_SECRET_KEY,
              "Authorization": `Bearer ${sessionToken}`
            }
          }
        );

        if (!userResponse.ok) {
          return json({ error: "Invalid login session" }, 401);
        }

        const user = await userResponse.json();

        const stateData = {
          user_id: user.id,
          expires: Date.now() + 600000,
          nonce: crypto.randomUUID()
        };

        const stateText = btoa(
          String.fromCharCode(
            ...new TextEncoder().encode(JSON.stringify(stateData))
          )
        ).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

        const key = await getHmacKey();

        const signature = await crypto.subtle.sign(
          "HMAC",
          key,
          new TextEncoder().encode(stateText)
        );

        const signatureText = btoa(
          String.fromCharCode(...new Uint8Array(signature))
        ).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

        const facebookURL = new URL(
          "https://www.facebook.com/v27.0/dialog/oauth"
        );

        facebookURL.searchParams.set("client_id", env.FACEBOOK_APP_ID);
        facebookURL.searchParams.set("redirect_uri", env.FACEBOOK_REDIRECT_URI);
        facebookURL.searchParams.set(
          "scope",
          "pages_show_list,pages_manage_posts,pages_read_engagement,read_insights"
        );
        facebookURL.searchParams.set("response_type", "code");
        facebookURL.searchParams.set("state", `${stateText}.${signatureText}`);

        return json({
          success: true,
          login_url: facebookURL.toString()
        });

      } catch {
        return json({ error: "Could not start Facebook Login" }, 500);
      }
    }

    // Facebook Login Callback
    if (url.pathname === "/auth/facebook/callback") {
      try {
        if (url.searchParams.has("error")) {
          return page("Facebook Login was cancelled or denied.");
        }

        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");

        if (!code || !state || !state.includes(".")) {
          return page("Invalid Facebook Login response.");
        }

        const [stateText, signatureText] = state.split(".");
        const key = await getHmacKey();

        const valid = await crypto.subtle.verify(
          "HMAC",
          key,
          decodeBase64Url(signatureText),
          new TextEncoder().encode(stateText)
        );

        if (!valid) {
          return page("Security verification failed.");
        }

        const stateData = JSON.parse(
          new TextDecoder().decode(decodeBase64Url(stateText))
        );

        if (!stateData.user_id || stateData.expires < Date.now()) {
          return page("Login session expired. Please try again.");
        }

        // Exchange Facebook code for user token
        const tokenURL = new URL(
          "https://graph.facebook.com/v27.0/oauth/access_token"
        );

        tokenURL.searchParams.set("client_id", env.FACEBOOK_APP_ID);
        tokenURL.searchParams.set("client_secret", env.FACEBOOK_APP_SECRET);
        tokenURL.searchParams.set("redirect_uri", env.FACEBOOK_REDIRECT_URI);
        tokenURL.searchParams.set("code", code);

        const tokenResponse = await fetch(tokenURL);
        const shortTokenData = await tokenResponse.json();

        if (!tokenResponse.ok || !shortTokenData.access_token) {
          return page("Could not verify Facebook authorization.");
        }

        // Exchange for long-lived user token
        const longURL = new URL(
          "https://graph.facebook.com/v27.0/oauth/access_token"
        );

        longURL.searchParams.set("grant_type", "fb_exchange_token");
        longURL.searchParams.set("client_id", env.FACEBOOK_APP_ID);
        longURL.searchParams.set("client_secret", env.FACEBOOK_APP_SECRET);
        longURL.searchParams.set(
          "fb_exchange_token",
          shortTokenData.access_token
        );

        const longResponse = await fetch(longURL);
        const longData = await longResponse.json();

        if (!longResponse.ok || !longData.access_token) {
          return page("Could not obtain a long-lived Facebook token.");
        }

        const userToken = longData.access_token;

        // Get Facebook Pages managed by this user
        const pagesURL = new URL(
          "https://graph.facebook.com/v27.0/me/accounts"
        );

        pagesURL.searchParams.set(
          "fields",
          "id,name,access_token,picture"
        );
        pagesURL.searchParams.set("access_token", userToken);

        const pagesResponse = await fetch(pagesURL);
        const pagesData = await pagesResponse.json();

        if (!pagesResponse.ok || !Array.isArray(pagesData.data)) {
          return page("Could not retrieve your Facebook Pages.");
        }

        if (pagesData.data.length === 0) {
          return page("No Facebook Pages were found for this account.");
        }

        const userId = stateData.user_id;

        // Save user connection
        await saveRows("facebook_connections", userId, [{
          user_id: userId,
          access_token: userToken,
          token_expires_at: new Date(
            Date.now() + (longData.expires_in || 5184000) * 1000
          ).toISOString()
        }]);

        // Save Page tokens
        const tokenRows = pagesData.data
          .filter(p => p.id && p.access_token)
          .map(p => ({
            user_id: userId,
            page_id: String(p.id),
            access_token: p.access_token
          }));

        // Save Page information
        const pageRows = pagesData.data
          .filter(p => p.id && p.name && p.access_token)
          .map(p => ({
            user_id: userId,
            page_id: String(p.id),
            page_name: p.name,
            page_picture_url: p.picture?.data?.url || null
          }));

        if (!tokenRows.length) {
          return page("No usable Facebook Page access was found.");
        }

        await saveRows("facebook_page_tokens", userId, tokenRows);
        await saveRows("facebook_pages", userId, pageRows);

        return page(
          "Facebook connected successfully! Your Pages have been saved."
        );

      } catch {
        return page(
          "Facebook connection failed. Please check your setup and try again."
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("SocialPilot AI is running");
  }
};
