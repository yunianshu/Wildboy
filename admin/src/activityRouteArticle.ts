export function validRouteArticleUrl(raw: string): boolean {
  const url = raw.trim();
  if (!url) return true;
  return url.length <= 2048
    && /^https:\/\/mp\.weixin\.qq\.com\/s[/?][^\s<>"'\\@]+$/.test(url);
}

// Use the normal entry page so login, eligibility, and existing orders go
// through the same checks as tapping the registration button in the app.
export function routeArticleSignupPath(id?: string): string {
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
    ? `pages/detail/index?id=${id}` : "";
}
