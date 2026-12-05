import React from 'react';

interface EditorialPageHeaderProps {
  readonly eyebrow: string;
  readonly title: string;
  readonly subtitle: string;
  readonly rightBadge?: React.ReactNode;
}

export const EditorialPageHeader: React.FC<EditorialPageHeaderProps> = ({
  eyebrow,
  title,
  subtitle,
  rightBadge,
}) => (
  <div className="page-header">
    <div>
      <div className="editorial-label">{eyebrow}</div>
      <h2 className="page-title">{title}</h2>
      <div className="page-subtitle">{subtitle}</div>
    </div>
    {rightBadge !== undefined && <div>{rightBadge}</div>}
  </div>
);
