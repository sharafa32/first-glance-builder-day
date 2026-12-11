# First Glance

Run a five-second homepage test. Upload a screenshot and copy the participant link. After the screenshot disappears, each participant answers “What do you think this app does?” They can also say whether they would use it and describe how. The private results link shows individual answers and the Yes, Maybe, and No counts.

## Run locally

Use Node.js 22.9 or newer.

~~~sh
npm start
~~~

Open http://127.0.0.1:4317. “Try a sample” opens the participant experience. “Use this image” lets you create a test from the sample screenshot and collect your own answers.

The demo binds to loopback. Open the participant link in a second browser window on the same computer. Keep the private results link to return to responses. The latest results link is also saved in the browser that created the test.

Without Supabase settings, the app stores uploads and answers in the gitignored .data directory. To change the directory, set FIRST_GLANCE_DATA_DIR.

## Use local Supabase

On Linux or macOS on Apple silicon, start the native Supabase stack from this directory. It assigns local ports, stores its state under .data, and applies the schema migration when initializing the database.

~~~sh
SUPABASE_HOME="$PWD/.data/supabase" npx --yes supabase@3.6.0 stack start \
  --stack first-glance-builder-day --runtime native --eager \
  --exclude auth,realtime,functions,studio,mail,analytics,pooler
~~~

Read the local API origin and server credential from the stack status. Copy .env.example to .env, set SUPABASE_URL to the API origin, and set SUPABASE_SECRET_KEY for a secret key or SUPABASE_SERVICE_ROLE_KEY for a legacy service-role JWT. Keep .env private and restart the app.

~~~sh
SUPABASE_HOME="$PWD/.data/supabase" npx --yes supabase@3.6.0 stack status \
  --stack first-glance-builder-day --env
~~~

The Node server uploads screenshots to a private Supabase Storage bucket and writes responses in Postgres. It checks the creator’s results key before returning answers. The participant link gives its holder access to the screenshot through the app.

~~~sh
npm run check
~~~
