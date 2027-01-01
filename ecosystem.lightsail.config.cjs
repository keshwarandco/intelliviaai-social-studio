module.exports = {
  apps: [
    {
      name: 'intellivia-api',
      script: 'apps/api/dist/server.js',
      node_args: '--max-old-space-size=128',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '160M',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        DEPLOYMENT_MODE: 'shared',
        REDIS_DB: 2,
        REDIS_KEY_PREFIX: 'intellivia:',
      },
    },
    {
      name: 'intellivia-worker',
      script: 'apps/worker/dist/index.js',
      node_args: '--max-old-space-size=128',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '160M',
      env: {
        NODE_ENV: 'production',
        DEPLOYMENT_MODE: 'shared',
        REDIS_DB: 2,
        REDIS_KEY_PREFIX: 'intellivia:',
        WORKER_CONCURRENCY: 2,
      },
    },
  ],
};
