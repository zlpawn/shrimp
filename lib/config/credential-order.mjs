export function selectFirstCredential({
  strategy,
  configOrder,
  available,
  candidates,
  cursor = null,
  random = Math.random,
}) {
  if (!candidates.length) return { credential: null, remember: false };
  if (!available.length) return { credential: candidates[0], remember: false };
  if (strategy === "random") {
    const index = Math.min(
      available.length - 1,
      Math.floor(random() * available.length),
    );
    return { credential: available[index], remember: false };
  }
  if (strategy === "round-robin") {
    const start = configOrder.findIndex((item) => item.credentialId === cursor);
    if (start === -1) return { credential: available[0], remember: true };
    const availableIds = new Set(available.map((item) => item.credentialId));
    for (let step = 1; step <= configOrder.length; step += 1) {
      const credential = configOrder[(start + step) % configOrder.length];
      if (availableIds.has(credential.credentialId)) {
        return { credential, remember: true };
      }
    }
    return { credential: available[0], remember: true };
  }
  return { credential: candidates[0], remember: false };
}

export function attemptSequence(candidates, first, maxAttempts) {
  const rest = candidates.filter((item) => item.credentialId !== first.credentialId);
  return [first, ...rest].slice(0, Math.max(0, maxAttempts));
}