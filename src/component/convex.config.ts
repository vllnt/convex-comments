import { defineComponent } from "convex/server";

/**
 * The comments component definition. Mount it in the host's `convex.config.ts`
 * with `app.use(component)`, or `app.use(component, { name })` for another
 * independent instance.
 */
const component = defineComponent("comments");

// Nest official child components here: import the child's `convex.config`
// from its package and pass it to `component.use(child)`.

export default component;
