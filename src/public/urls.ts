/** The one place that maps a content type and slug to its public address. */
export function publicUrl(type: string, slug: string): string {
  switch (type) {
    case 'home':
      return '/';
    case 'how-we-work':
      return '/how-we-work';
    case 'page-intros':
      return '/services';
    case 'about':
      return '/about';
    case 'services':
      return `/services/${slug}`;
    case 'products':
      return `/products/${slug}`;
    case 'open-source':
      return '/open-source';
    case 'updates':
      return `/updates/${slug}`;
    case 'legal':
      return `/legal/${slug}`;
    default:
      return '/';
  }
}
