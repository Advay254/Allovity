export interface NavItem {
  label: string;
  href: string;
}

/** Which optional sections the public site currently shows. */
export interface SectionFlags {
  products: boolean;
  openSource: boolean;
  updates: boolean;
}

/** Public navigation. Optional sections only appear when they have something to show. */
export function primaryNav(flags: SectionFlags): NavItem[] {
  const items: NavItem[] = [{ label: 'Services', href: '/services' }];
  if (flags.products) items.push({ label: 'Products', href: '/products' });
  if (flags.openSource) items.push({ label: 'Open source', href: '/open-source' });
  items.push({ label: 'How we work', href: '/how-we-work' });
  items.push({ label: 'About', href: '/about' });
  if (flags.updates) items.push({ label: 'Updates', href: '/updates' });
  return items;
}

export const headerCta: NavItem = { label: 'Start a project', href: '/contact' };

export function footerGroups(flags: SectionFlags): Array<{ title: string; items: NavItem[] }> {
  return [
    { title: 'Studio', items: primaryNav(flags).concat([{ label: 'Contact', href: '/contact' }]) },
    {
      title: 'Legal',
      items: [
        { label: 'Privacy policy', href: '/legal/privacy' },
        { label: 'Terms of use', href: '/legal/terms' },
        { label: 'Cookie notice', href: '/legal/cookies' },
      ],
    },
  ];
}
