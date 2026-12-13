/** Browser helper: credentials remain HttpOnly; a rejected session requires login. */
export const sessionFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (response.status === 401) window.location.assign("/login?expired=1");
  return response;
};
