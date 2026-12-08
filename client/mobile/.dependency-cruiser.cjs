/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-food-to-other-subapps',
      comment: 'Food must not import other sub-apps or Home. Only Home aggregates across sub-apps.',
      severity: 'error',
      from: { path: '^src/features/food/' },
      to: { path: '^src/features/(ecommerce|pharma|home)/' },
    },
    {
      name: 'no-ecommerce-to-other-subapps',
      comment: 'Ecommerce must not import other sub-apps or Home. Only Home aggregates across sub-apps.',
      severity: 'error',
      from: { path: '^src/features/ecommerce/' },
      to: { path: '^src/features/(food|pharma|home)/' },
    },
    {
      name: 'no-pharma-to-other-subapps',
      comment: 'Pharma must not import other sub-apps or Home. Only Home aggregates across sub-apps.',
      severity: 'error',
      from: { path: '^src/features/pharma/' },
      to: { path: '^src/features/(food|ecommerce|home)/' },
    },
    {
      name: 'no-food-cards-outside-food-or-home',
      comment: 'Food product cards belong to the Food sub-app and Home only — never another sub-app.',
      severity: 'error',
      from: { pathNot: '^src/features/(food|home)/' },
      to: { path: '^src/features/food/cards/' },
    },
    {
      name: 'no-ecommerce-cards-outside-ecommerce-or-home',
      comment: 'Mart/Grocery cards belong to ecommerce and Home only — never another sub-app.',
      severity: 'error',
      from: { pathNot: '^src/features/(ecommerce|home)/' },
      to: { path: '^src/features/ecommerce/cards/' },
    },
    {
      name: 'no-pharma-cards-outside-pharma-or-home',
      comment: 'Pharma product cards belong to the Pharma sub-app and Home only — never another sub-app.',
      severity: 'error',
      from: { pathNot: '^src/features/(pharma|home)/' },
      to: { path: '^src/features/pharma/cards/' },
    },
    {
      name: 'no-shared-primitives-depend-on-features',
      comment: 'components/shared are low-level primitives; they must not depend on feature modules.',
      severity: 'error',
      from: { path: '^src/components/shared/' },
      to: { path: '^src/features/' },
    },
    {
      name: 'no-preview-fixtures-in-app-code',
      comment:
        'data/delivery/** is the deliveryPreview APK fixture layer. Only src/features/delivery-partner/preview/** ' +
        'may import it; the production delivery bundle never does.',
      severity: 'error',
      from: { pathNot: '^(src/features/delivery-partner/preview/|data/delivery/)' },
      to: { path: '^data/delivery/' },
    },
    {
      name: 'no-preview-modules-outside-preview',
      comment:
        'previewGateway / PreviewScenarioRail are reached only from index.delivery.preview.js via the ' +
        'preview folder itself — never from a production screen or entry.',
      severity: 'error',
      from: { pathNot: '^src/features/delivery-partner/preview/' },
      to: { path: '^src/features/delivery-partner/preview/' },
    },
    {
      name: 'preview-fixtures-depend-only-on-wire-types',
      comment:
        'The fixture layer may read the gateway wire types and its own siblings — nothing else from src/.',
      severity: 'warn',
      from: { path: '^data/delivery/' },
      to: { pathNot: '^(src/services/api/|data/delivery/)' },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    // data/delivery is cruised so the two preview-isolation rules above can see it.
    includeOnly: '^(src/|data/delivery/)',
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    tsPreCompilationDeps: true,
    exclude: {
      path: '\\.swp$',
    },
  },
};
