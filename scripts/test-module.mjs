let m1;
import('../lib/show-runner/scene-policy.mjs').then(m => {
  m1 = m;
  console.log('first:', m1.MODULE_INSTANCE_ID);
  return import('../lib/show-runner/scene-policy.mjs');
}).then(m2 => {
  console.log('second:', m2.MODULE_INSTANCE_ID);
  console.log('same:', m1 === m2);
});
