export interface RedisConfigClient {
  config(subcommand: 'GET', parameter: string): Promise<unknown>;
}

function extractMaxMemoryPolicy(response: unknown): string | undefined {
  if (Array.isArray(response)) {
    for (let i = 0; i + 1 < response.length; i += 2) {
      if (response[i] === 'maxmemory-policy' && typeof response[i + 1] === 'string') {
        return response[i + 1];
      }
    }
    return undefined;
  }

  if (response && typeof response === 'object' && 'maxmemory-policy' in response) {
    const value = (response as Record<string, unknown>)['maxmemory-policy'];
    return typeof value === 'string' ? value : undefined;
  }

  return undefined;
}

export async function assertRedisNoEviction(client: RedisConfigClient): Promise<void> {
  const response = await client.config('GET', 'maxmemory-policy');
  const policy = extractMaxMemoryPolicy(response);

  if (!policy) {
    throw new Error('Unable to verify Redis maxmemory-policy; expected "noeviction"');
  }

  if (policy.toLowerCase() !== 'noeviction') {
    throw new Error(
      `Unsafe Redis maxmemory-policy "${policy}": must be "noeviction" to prevent queue eviction`
    );
  }
}
