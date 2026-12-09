import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import TraceStep from './components/TraceStep.vue'
import ExerciseBox from './components/ExerciseBox.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('TraceStep', TraceStep)
    app.component('ExerciseBox', ExerciseBox)
  },
} satisfies Theme
