import { resolveSeeAllDestination, type SeeAllSection } from '../sduiSeeAll';

const dish = (id: string) =>
  ({
    id,
    venueId: 'st-1',
    name: id,
    price: 100,
    inStock: true,
  }) as NonNullable<SeeAllSection['dishes']>[number];

describe('resolveSeeAllDestination', () => {
  it('opens a rail\'s own row list instead of re-opening the sub-app it sits on', () => {
    const destination = resolveSeeAllDestination(
      {
        id: 'foodSpecials',
        kind: 'dishRail',
        title: 'Dishes',
        seeAllLabel: 'View all',
        seeAllRoute: 'faazio://food',
        dishes: [dish('d-1'), dish('d-2')],
      },
      'FOOD',
    );
    expect(destination).toEqual({
      kind: 'sectionList',
      vertical: 'FOOD',
      sectionId: 'foodSpecials',
      title: 'Dishes',
      productIds: [],
      dishIds: ['d-1', 'd-2'],
    });
  });

  it('opens a product rail\'s own row list', () => {
    const destination = resolveSeeAllDestination(
      {
        id: 'dealsOfDay',
        kind: 'productRail',
        title: 'Deals of the Day',
        seeAllLabel: 'See all',
        seeAllRoute: 'faazio://mart',
        products: [{ id: 'p-1' }, { id: 'p-2' }],
      },
      'MART',
    );
    expect(destination).toEqual({
      kind: 'sectionList',
      vertical: 'MART',
      sectionId: 'dealsOfDay',
      title: 'Deals of the Day',
      productIds: ['p-1', 'p-2'],
      dishIds: [],
    });
  });

  it('opens a store rail\'s own venue list, never the sub-app home', () => {
    const destination = resolveSeeAllDestination(
      {
        id: 'mostRatedDining',
        kind: 'storeRail',
        title: 'Most Rated',
        seeAllLabel: 'View all',
        seeAllRoute: 'faazio://food/stores',
        stores: [{ id: 'st-1' }, { id: 'st-2' }],
      },
      'FOOD',
    );
    expect(destination).toEqual({
      kind: 'storeList',
      vertical: 'FOOD',
      title: 'Most Rated',
      storeIds: ['st-1', 'st-2'],
    });
  });

  it('keeps the category drill-in when the section resolves to a taxonomy category', () => {
    const destination = resolveSeeAllDestination(
      {
        id: 'mens',
        kind: 'audienceGrid',
        title: 'Mens',
        seeAllLabel: 'View all',
        seeAllRoute: 'faazio://mart/category/cat_mens',
        taxonomyCategoryIds: ['cat_mens'],
      },
      'MART',
    );
    expect(destination).toEqual({
      kind: 'categoryDrillIn',
      app: 'FA_MART',
      categoryId: 'cat_mens',
      title: 'Mens',
    });
  });

  it('still opens the sub-app when a root-host rail carries no rows', () => {
    const destination = resolveSeeAllDestination(
      {
        id: 'emptyRail',
        kind: 'productRail',
        title: 'Offers',
        seeAllLabel: 'View all',
        seeAllRoute: 'faazio://mart',
      },
      'MART',
    );
    expect(destination).toEqual({ kind: 'subApp', app: 'FA_MART' });
  });
});
