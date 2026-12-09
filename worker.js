

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/api/health") {
      return Response.json({
        success: true,
        message: "SocialPilot AI Worker is running"
      });
    }

    // Start Facebook Login
    if (url.pathname === "/auth/facebook" && request.method === "POST") {
      try {
        const auth = request.headers.get("Authorization");

        if (!auth || !auth.startsWith("Bearer ")) {
          return Response.json(
            { error: "Please login first" },
            { status: 401 }
          );
        }

        const accessToken = auth.slice(7);

        const userResponse = await fetch(
          `${env.SUPABASE_URL}/auth/v1/user`,
          {
            headers: {
              "apikey": env.SUPABASE_SECRET_KEY,
              "Authorization": `Bearer ${accessToken}`
            }
          }
        );

        if (!userResponse.ok) {
          return Response.json(
            { error: "Invalid login session" },
            { status: 401 }
          );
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
        )
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");

        const key = await crypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(env.FACEBOOK_APP_SECRET),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"]
        );

        const signature = await crypto.subtle.sign(
          "HMAC",
          key,
          new TextEncoder().encode(stateText)
        );

        const signatureText = btoa(
          String.fromCharCode(...new Uint8Array(signature))
        )
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");

        const state = `${stateText}.${signatureText}`;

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
        facebookURL.searchParams.set("state", state);

        return Response.json({
          success: true,
          login_url: facebookURL.toString()
        });

      } catch (error) {
        return Response.json(
          { error: "Facebook login could not start" },
          { status: 500 }
        );
      }
    }

    // Facebook OAuth callback
    if (url.pathname === "/auth/facebook/callback") {
      return new Response(
        "Facebook callback route is ready. Connection storage will be added next.",
        { headers: { "Content-Type": "text/plain" } }
      );
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("SocialPilot AI is running");
  }
};
