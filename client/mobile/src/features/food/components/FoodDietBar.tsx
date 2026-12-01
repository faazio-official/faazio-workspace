import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { vs } from '@/utils/responsive';
import DietToggle from './DietToggle';

/**
 * The All / Veg / Non-Veg filter with the veg marks, centred on its own line
 * under the hero banner. Moved out of the compact `FoodHeader`, where it
 * cramped the search field. Uncontrolled: reads/writes the shared
 * `foodFilterStore` like the rest of the Food home.
 */
const FoodDietBar = memo(function FoodDietBar() {
  return (
    <View style={styles.wrap}>
      <DietToggle />
    </View>
  );
});

export default FoodDietBar;

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: vs(12),
    paddingBottom: vs(4),
  },
});
